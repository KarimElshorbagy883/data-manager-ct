# M290 TDMS Editor & Simulation Workbench

A single-page tool for viewing M290 consistometer TDMS files in a Data Manager style chart, making clearly labelled edits and simulations, and exporting PNG, PDF, CSV and TDMS.

Designed by Karim Elshorbagy.

## Use

Open `dist/Fann_M290_TDMS_Workbench.html` in Chrome or Edge. Everything runs in the browser; no file is sent anywhere.

- **New project from .tdms file:** opens a .tdms file (or a .zip holding one).
- **Scales:** click any scale on the chart to type its top and bottom values.
- **Save TDMS:** saves the original unchanged, or an edited copy marked "Edited" in its file properties.

## Data rules

- The original TDMS file is never changed. Edits and simulations are stored separately, with a full history and undo/redo.
- Every export of an edited or simulated dataset carries its edit status and edit log.
- Edited or simulated charts are not certified API measurements or client-approved results.

## Build

The page is built from the files in `src/`:

```
python3 build.py dist/Fann_M290_TDMS_Workbench.html
```

## Files

- `src/tdms.js`: TDMS reader and writer
- `src/chart.js`: chart drawing
- `src/pdf.js`: PDF export
- `src/edit.js`: editing tools
- `src/sha256.js`: file fingerprints
- `src/app.js`, `src/index.html`, `src/app.css`: the app
