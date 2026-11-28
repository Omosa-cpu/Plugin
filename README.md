# Beat Marker

Beat Marker is a local-only Premiere Pro UXP panel built on this repository's
React starter. Select one audio-bearing clip on the active sequence, then click
**Auto Detect & Add Markers** to analyze its source and add sequence markers.
No network access or cloud service is used.

## Compatibility and format support

- UXP manifest version 5; Premiere Pro 26.2.0 or later.
- Reliably reads uncompressed integer PCM WAV files (8-, 16-, 24-, or 32-bit).
- MP3 files are decoded locally with the bundled pure-JavaScript `js-mp3`
  decoder; Web Audio and WebAssembly are not used. PCM is processed frame by
  frame and downsampled to reduce peak memory. This decoder supports MPEG-1
  Layer III files.
- For MP4/MOV, AAC, and floating-point WAV, the panel feature-detects UXP's Web
  Audio `AudioContext.decodeAudioData` and tries the host decoder. Codec/container
  support varies by Premiere UXP runtime.
- The plugin needs local file-system access to open the selected clip's source
  path. The manifest requests `localFileSystem: "fullAccess"` so the panel can
  read that path without asking the user to browse for the same file.
- Premiere selection changes are refreshed with the panel's **Refresh** button.
- Only one selected audio-bearing clip is processed at a time. The panel can
  use a selected video clip's embedded audio when the host decoder can decode
  its source.
- Beat detection estimates tempo in the 60-200 BPM range. Tempo can be
  ambiguous for sparse, syncopated, or strongly half-/double-time material.
- The complete source media file is read in memory. Long or high-rate files can
  use substantial memory, though MP3 PCM is processed one frame at a time.
  WAV, MP3, and beat analysis yield between chunks so the panel can update its
  progress. Native compressed media decoding for other supported formats is
  controlled by the UXP host.
- MP3 input is decoded frame by frame, mixed to mono, and downsampled to
  approximately 11 kHz before beat analysis. Progress updates are batched to
  keep the UXP panel responsive without excessive UI work.
- Marker creation and removal are grouped into one Premiere undo transaction.
  Marker color is applied in a second transaction, so undo color separately
  from marker creation.
- Variable-speed/time-remapping effects are not interpreted; mapping uses the
  clip's reported constant speed and reverse state.

## Development

Install the starter dependencies if they are not installed:

```sh
npm install
```

Build the plugin:

```sh
npm run build
```

Run the local tests:

```sh
npm test
```

The tests use a generated PCM WAV sample and mocked Premiere objects and MP3
decoder. They verify WAV decoding, beat detection, MP3 PCM conversion,
selection/source-file handling, host compressed-media decode fallback,
clip-time mapping, intervals, marker clearing, marker colors, and transaction
grouping. They do not replace testing inside Premiere Pro.

## Load and debug with UXP Developer Tool

1. Run `npm run build` from the project root.
2. Launch Premiere Pro 26.2.0 or later and open a project.
3. Open UXP Developer Tool and choose **Add Plugin**. Select
   `plugin\manifest.json`.
4. In the Beat Marker plugin row, open its **More** menu, then choose
   **Options > Advanced**. Set the plugin folder to this project's `dist`
   directory.
5. Choose **Load** in UXP Developer Tool. If prompted, approve the local
   file-system permission needed to read the selected media.
6. Open the **Beat Marker** panel in Premiere Pro (from its UXP plugin panel
   menu). Select one audio clip or a video clip with embedded audio on the
   active sequence and press **Refresh**.
7. Click **Auto Detect & Add Markers**. The panel reports progress and, on
   success, the estimated BPM and number of markers added.
8. To inspect logs and the panel, choose **Debug** from the plugin row in UXP
   Developer Tool. The starter also provides `npm run uxp:debug` after the
   plugin has been loaded and the `dist` folder has been configured.

For iterative development, run `npm run watch` to rebuild on source changes.
Use **Load & Watch** in UXP Developer Tool if available for the configured
plugin.

## Project layout

- `plugin\manifest.json` — manifest v5, Premiere host and panel registration.
- `src\index.jsx` and `src\controllers\PanelController.jsx` — UXP entrypoint and
  React panel lifecycle.
- `src\panels\Demos.jsx` and `src\components\Home.jsx` — existing starter panel
  structure and Beat Marker interface.
- `src\beatDetect.js` — Premiere-independent WAV decoding and spectral-flux
  beat detection.
- `src\premiereClip.js` — selected clip lookup and local source audio decode.
- `src\premiereMarkers.js` — clip-to-sequence time mapping and marker actions.
- `webpack.config.js` — bundles the panel into `dist` and copies the plugin
  manifest and icons.
