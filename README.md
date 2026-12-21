# GPS Overlay Toolkit

**GPS Overlay Toolkit** is a lightweight, browser-based suite of tools for working with GPX files and converting them into video-friendly overlays. Built for mountain biking and action sports, the toolkit is especially helpful for creators using **DaVinci Resolve** to visualize real-time GPS movement on screen.

## 🌍 Tools Included

### 📌 GPX to SVG/SPL Converter

- Converts `.gpx` files to:
  - **SVG** route overlays
  - **SPL** timing files compatible with DaVinci Resolve
- Customize:
  - Path color, thickness, drop shadow, and offset
  - Video frame rate (including 23.976 and 29.97 fps)
- Real-time preview before download
- For SPL animation, export a **recorded activity** with a timestamp at every GPX point. A planned route without timestamps can still make an SVG.

### ✂️ GPX Trimmer Tool

- Visually trims the start and end of a GPX track
- Live map preview using Leaflet
- Export the cleaned `.gpx` file

---

## 📂 Project Structure

```
GPS Overlay Toolkit
├─ GPX 2 SVG and SPL
│  ├─ gpx-core.js            (parsing, layouts, SPL and pause removal; no page code)
│  ├─ gpx-svg-spl-script.js  (SVG drawing, inputs and downloads)
│  ├─ gpx-svg-spl-styles.css
│  └─ gpx-svg-spl.html
├─ GPX Trimmer
│  ├─ gpx-trimmer-script.js
│  ├─ gpx-trimmer-styles.css
│  └─ gpx-trimmer.html
├─ guide
│  └─ index.html
├─ images
│  ├─ YouTube Banner.png
│  └─ youtube-icon.png
├─ tests
│  ├─ core.test.cjs          (unit tests of gpx-core.js)
│  ├─ converter.browser.cjs  (browser test of both pages)
│  └─ fixtures
│     ├─ make-sample-ride.cjs
│     └─ sample-ride.gpx
├─ index.html
├─ main-page-styles.css
├─ package.json             (test scripts only; the site needs no build)
└─ README.md
```

---

## 🧪 Tests

The site itself needs no installation. The tests need Node.js 22 or newer:

```
npm install
npx playwright install chromium
npm test
```

`npm run test:unit` checks the GPX logic in Node against a synthetic sample ride (`tests/fixtures/sample-ride.gpx`). It covers dot sync on both graphics, true route proportions, timestamps and pause removal. `npm run test:browser` drives both pages in Chromium. The same tests run on every push and pull request in GitHub Actions.

---

## 🚀 Getting Started

1. Clone or download the repo
2. Open `index.html` in your browser
3. Use the tools directly – no installation or internet required (except for map tiles in the Trimmer)

---

## 🎬 Use Case: Mountain Biking

Originally designed to overlay GPS tracks on MTB videos recorded with a GoPro, this toolkit allows riders to:

- Trim out parking lot/road sections
- Customize visuals to match their video aesthetic
- Create high-quality overlays synced to frame rate

---

## 📃 License

This project is licensed under the [MIT License](LICENSE).

---

## 🙋 Support

If you encounter issues or want to request features:

- Leave a comment on the YouTube channel: [Bikes with Ben](https://www.youtube.com/@bikes-with-ben)

---

## Browser regression test

From the repository root, with Node.js and npm installed:

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
node tests/converter.browser.cjs
```

The test opens the local home page, uses the converter’s file picker, and checks
the downloaded SVG and SPL files. To use an already-installed Chromium, set
`CHROMIUM_PATH` to its executable.

---

## 🤝 Contributing

If you have ideas for improvements or new features:

- Fork the repo
- Make your changes
- Submit a pull request!

Found a bug or issue? Feel free to open an issue and describe it.
