# @taeyoon0137/bodygroovn

## 6.0.3

### Patch Changes

- 71bd481: Fix an image job starting after the local server has closed, which could keep its process running for up to a minute.
- 71bd481: Fix the local server closing the connection without an answer when a request takes longer than its time limit. It now reports a timeout error.

## 6.0.2

### Patch Changes

- 8e72e02: Fix the local server hanging on damaged WMV, WMA and ASF files.
- 8e72e02: Fix settings saved in the project file being lost when a composition name or another value contains quotes, apostrophes or line breaks.

## 6.0.1

### Patch Changes

- e49a80e: Fix the panel freezing when the Annotations tab opens, and restore the intended pauses between After Effects requests in Supported Features and in Preview with the timeline locked.
- 6e31dc6: Update the panel's bundled libraries, including React 19.3, React Redux, Redux-Saga, Reselect, react-colorful, and uuid, and rebuild the panel and local server with current build tools. No export behavior changes are intended.

## 6.0.0

### Major Changes

- 081d301: Launch bodygroovn as an independently maintained, Lottie-only After Effects exporter with modern CEP tooling and After Effects 2025–2026 compatibility.
