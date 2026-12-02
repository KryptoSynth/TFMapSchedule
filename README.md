# The Finals Map Rotation Tracker

A client-side map rotation tracker and session counter for THE FINALS with browser notifications support. The site must remain open (or in a background tab without throttling) for rotation changes to be detected.

## Credits and licenses

- The original site reference is [PBmap](https://github.com/azeezfedille/PBmap) by [@azeezfedille](https://github.com/azeezfedille).

- **Saira by the Saira Project Authors (Omnibus-Type)** is served remotely by Google Fonts. It is licensed under [SIL Open Font License 1.1](https://github.com/google/fonts/blob/main/ofl/saira/OFL.txt).

- Map images are encoded in JPEG XL format with progressive encoding using [`cjxl`](https://github.com/libjxl/libjxl), licensed under the [3-Clause BSD License](https://github.com/libjxl/libjxl/blob/main/LICENSE) and in WebP format using [ImageMagick](https://imagemagick.org/), licensed under the [ImageMagick License](https://imagemagick.org/license). Map images are the property of Embark Studios AB.

- The timers are synchronized with the [UTCTime public UTC API](https://utctime.app/api). The clock synchronizes on page load, every hour while the page is open, when the page becomes visible again, and when network connectivity returns. Between synchronizations, it uses the browser's monotonic clock.

## Session data

All data is stored locally in the browser.
