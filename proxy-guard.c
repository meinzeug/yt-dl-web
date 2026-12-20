// Linux launcher for Pull's media tools. Children inherit both restrictions.
// The monitor never relays traffic: it performs connect(2) on a duplicate of
// the caller's socket, using a private copy of the validated destination.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>

static unsigned short allowed_port;

static void fail(void) {
    fputs("Pull: Der lokale Netzwerkschutz konnte nicht gestartet werden.\n", stderr);
    _exit(125);
}

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define EQ(value, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, value, yes, no)
#define RETURN(value) BPF_STMT(BPF_RET | BPF_K, value)
#define DENY RETURN(SECCOMP_RET_ERRNO | EACCES)
#define ALLOW RETURN(SECCOMP_RET_ALLOW)
#define BLOCK_FASTOPEN(call, field) \
    EQ(SYS_##call, 0, 4), LOAD(field), \
    BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, MSG_FASTOPEN, 0, 1), DENY, ALLOW

static int restrict_worker(void) {
    // Even an unmediated connect must never succeed from a worker.
    struct landlock_ruleset_attr rules = { .handled_access_net = LANDLOCK_ACCESS_NET_CONNECT_TCP };
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)) fail();
    int policy = syscall(SYS_landlock_create_ruleset, &rules, sizeof(rules), 0);
    if (policy < 0 || syscall(SYS_landlock_restrict_self, policy, 0)) fail();
    close(policy);

    struct sock_filter code[] = {
        LOAD(arch),
#if defined(__x86_64__)
        EQ(AUDIT_ARCH_X86_64, 1, 0),
#elif defined(__aarch64__)
        EQ(AUDIT_ARCH_AARCH64, 1, 0),
#else
#error Unsupported architecture
#endif
        RETURN(SECCOMP_RET_KILL_PROCESS),
        LOAD(nr),
        BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1), DENY, // x32 ABI
        EQ(SYS_io_uring_setup, 0, 1), DENY,
        EQ(SYS_connect, 0, 1), RETURN(SECCOMP_RET_USER_NOTIF),
        BLOCK_FASTOPEN(sendto, args[3]),
        BLOCK_FASTOPEN(sendmsg, args[2]),
        BLOCK_FASTOPEN(sendmmsg, args[3]),
        EQ(SYS_socket, 1, 0), ALLOW,
        LOAD(args[0]),
        EQ(AF_UNIX, 0, 1), ALLOW,
        EQ(AF_INET, 1, 0), RETURN(SECCOMP_RET_ERRNO | EAFNOSUPPORT),
        LOAD(args[1]),
        BPF_STMT(BPF_ALU | BPF_AND | BPF_K, ~(SOCK_CLOEXEC | SOCK_NONBLOCK)),
        EQ(SOCK_STREAM, 1, 0), DENY,
        LOAD(args[2]),
        EQ(0, 1, 0), EQ(IPPROTO_TCP, 0, 1), ALLOW, DENY
    };
    struct sock_fprog filter = { .len = sizeof(code) / sizeof(*code), .filter = code };
    int listener = syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_NEW_LISTENER, &filter);
    if (listener < 0) fail();
    return listener;
}

// Notifications identify the calling thread. Before Linux 6.9 pidfd_open
// accepts only thread-group leaders, which share the worker's socket table.
static int process_fd(unsigned tid) {
    int fd = syscall(SYS_pidfd_open, tid, 0);
    if (fd >= 0 || errno != EINVAL) return fd;
    char file[64], line[128];
    snprintf(file, sizeof(file), "/proc/%u/status", tid);
    FILE *status = fopen(file, "r");
    if (!status) return -1;
    unsigned leader;
    while (fgets(line, sizeof(line), status)) {
        if (sscanf(line, "Tgid: %u", &leader) == 1) {
            fd = syscall(SYS_pidfd_open, leader, 0);
            break;
        }
    }
    fclose(status);
    return fd;
}

static int checked_connect(int listener, struct seccomp_notif *request) {
    struct sockaddr_storage address = {0};
    size_t size = request->data.args[2];
    if (size < sizeof(sa_family_t) || size > sizeof(address)) return EACCES;
    struct iovec here = { &address, size }, there = { (void *)request->data.args[1], size };
    if (process_vm_readv(request->pid, &here, 1, &there, 1, 0) != (ssize_t)size) return EACCES;
    if (address.ss_family != AF_UNIX) {
        const struct sockaddr_in *v4 = (const struct sockaddr_in *)&address;
        if (address.ss_family != AF_INET || size != sizeof(*v4) ||
            v4->sin_addr.s_addr != htonl(INADDR_LOOPBACK) || v4->sin_port != htons(allowed_port))
            return EACCES;
    }
    int process = process_fd(request->pid);
    if (process < 0) return EACCES;
    int socket = syscall(SYS_pidfd_getfd, process, request->data.args[0], 0);
    close(process);
    if (socket < 0) return EACCES;
    int result = EACCES;
    if (!ioctl(listener, SECCOMP_IOCTL_NOTIF_ID_VALID, &request->id))
        result = connect(socket, (struct sockaddr *)&address, size) ? errno : 0;
    close(socket);
    return result;
}

static volatile sig_atomic_t worker;
static void forward(int sig) {
    if (worker > 0) kill(worker, sig);
}

int main(int argc, char **argv) {
    int channel[2];
    if (argc < 3) fail();
    char *end;
    long port = strtol(argv[1], &end, 10);
    if (*end || port < 1 || port > 65535 || port == 17854) fail();
    allowed_port = (unsigned short)port;
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, channel)) fail();
    pid_t parent = getpid();
    worker = fork();
    if (worker < 0) fail();
    if (!worker) {
        close(channel[0]);
        if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent) fail();
        int listener = restrict_worker();
        // Wait until the parent has duplicated the notification descriptor.
        char ready;
        if (write(channel[1], &listener, sizeof(listener)) != sizeof(listener) ||
            read(channel[1], &ready, 1) != 1) _exit(125);
        close(channel[1]);
        close(listener);
        execvp(argv[2], argv + 2);
        _exit(errno == ENOENT ? 127 : 126);
    }
    close(channel[1]);
    signal(SIGINT, forward);
    signal(SIGTERM, forward);
    signal(SIGHUP, forward);
    int id, pidfd = process_fd(worker);
    if (pidfd < 0 || read(channel[0], &id, sizeof(id)) != sizeof(id)) fail();
    int listener = syscall(SYS_pidfd_getfd, pidfd, id, 0);
    if (listener < 0 || write(channel[0], "1", 1) != 1) fail();
    close(channel[0]);
    struct pollfd watches[] = { {pidfd, POLLIN, 0}, {listener, POLLIN, 0} };
    for (;;) {
        if (poll(watches, 2, -1) < 0) {
            if (errno == EINTR) continue;
            fail();
        }
        if (watches[0].revents || (watches[1].revents & POLLHUP)) break;
        struct seccomp_notif request = {0};
        if (ioctl(listener, SECCOMP_IOCTL_NOTIF_RECV, &request)) {
            if (errno == EINTR || errno == ENOENT) continue;
            fail();
        }
        struct seccomp_notif_resp response = { .id = request.id,
            .error = -checked_connect(listener, &request) };
        if (ioctl(listener, SECCOMP_IOCTL_NOTIF_SEND, &response) && errno != ENOENT) fail();
    }
    int status;
    if (waitpid(worker, &status, 0) < 0) fail();
    return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}
