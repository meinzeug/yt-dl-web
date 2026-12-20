import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { loadLocalMediaProxy, mediaProxy, saveRoutingMode, validPort } from './media-proxy.js';

// No installed packages are needed for first-run setup. Only ask here if
// dependencies have to be downloaded before the dashboard can be displayed.
loadLocalMediaProxy();
if (mediaProxy() === null) {
  if (!stdin.isTTY) {
    console.error('Bitte zuerst interaktiv starten oder DOWNLOAD_PROXY setzen. / Run interactively first or set DOWNLOAD_PROXY.');
    process.exitCode = 1;
  } else {
    const prompt = createInterface({ input: stdin, output: stdout });
    try {
      console.log('Pull benötigt Internet für die Installation. / Pull needs internet access to install dependencies.');
      const answer = (await prompt.question('Lokaler HTTP-Proxy-Port / Local HTTP proxy port (127.0.0.1)\nOder DIRECT für die öffentliche IP dieses Geräts / Or DIRECT to use this device’s public IP: ')).trim();
      if (answer === 'DIRECT') saveRoutingMode('normal', true);
      else if (/^\d+$/.test(answer) && validPort(Number(answer))) saveRoutingMode('proxy', false, { proxyPort: Number(answer) });
      else {
        console.error('Kein Internetzugang ausgewählt. / No connection selected.');
        process.exitCode = 1;
      }
    } finally { prompt.close(); }
  }
}
