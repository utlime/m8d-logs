# M8D Log Viewer

A static web page for viewing **ToolkitRC M8D** charger logs as interactive charts. Drop one or more log files onto the page, and it parses them in your browser. Nothing gets uploaded.

**Live:** https://utlime.github.io/m8d-logs/

## Features

- **Single-log view.** Stacked panels share one time axis: pack voltage, current, power, capacity, per-cell voltage, temperature, and input voltage. Charge and discharge phases are shaded, and you can toggle panels on and off.
- **Compare view.** Overlays one metric from up to 8 logs. You can filter to the discharge or charge phase, with each log aligned to t=0. The x-axis can be time or **capacity (mAh)**, which is the best way to compare packs.
- **Summary.** Shows final capacity, a phase table, internal resistance per cell, charger settings, and the error status.
- **Error marking.** If the charger stopped with an error, the last sample is marked on the chart. For temperature errors the viewer notes which sensor actually rose, since the M8D message can name the wrong one.
- **External temp sensor dropouts.** Short runs of 0 °C readings from the external sensor between real readings are treated as gaps instead of being plotted as drops to zero.
- **Export PNG.** The button (or the camera icon in the chart toolbar) saves a 2× PNG for sharing.

## Log format

The M8D saves `.xls` files, but they're tab-separated text with `==Items==`, `==Data==`, `==End==`, and `==Error==` sections. In Cycle mode the charger's clock and capacity counter reset in ways that don't always line up. The parser works out phase boundaries from the direction of the current and from capacity-counter resets (see `js/parser.mjs`).

## Development

There's no build step. The code is native ES modules (`.mjs`), and Plotly is loaded from a CDN through an import map in `index.html`.

```sh
npm start          # serves the folder at http://localhost:3000
```

ES modules don't load over `file://`, so you need a local server.

The parser is DOM-free, so it can be run from Node:

```sh
node --input-type=module -e "
import { readFileSync } from 'node:fs';
import { parseM8dLog } from './js/parser.mjs';
const log = parseM8dLog(readFileSync('log/CH0_Lion_2S_3.xls', 'utf8'), 'test');
console.log(log.phases, log.end);
"
```

## Deploy to GitHub Pages

1. Push to GitHub.
2. Go to **Settings → Pages → Build and deployment**. Set the source to **Deploy from a branch**, then choose `main` and the `/ (root)` folder.
3. The site appears at https://utlime.github.io/m8d-logs/.
