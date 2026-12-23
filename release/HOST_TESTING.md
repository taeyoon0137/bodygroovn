# Testing in After Effects

Test in After Effects when a change can affect the host: ExtendScript in `bundle/jsx/`, the CEP manifest, the local server, the PNG worker, or the panel's bridge to them. The test does not block a release, but the release notes say so when a version was not tested.

To test before a release, download the `unsigned-payload` artifact from the Check run of the commit and load it as a development extension, or build the panel locally as described in the [README](../README.md#development).

## Environments

- Windows with After Effects 2025
- Windows with After Effects 2026
- macOS with After Effects 2025
- macOS with After Effects 2026

Select **Tested in After Effects 2025 and 2026 on Windows and macOS** when running the Release workflow only if the released commit passed in all four. Record the operating system version, the After Effects version and build, and the commit for each.

## What to check

- The `bodygroovn` menu and panel open, and the UI does not freeze.
- Standard and segmented JSON, Demo HTML and Standalone JS exports.
- Images, fonts, audio, expressions and annotations.
- Essential Properties, and gradient and text slots.
- Every PNG palette setting, and that unsupported PNG files are preserved.
- Browser, iOS and Android reports.
- Local preview, and the `lottie.js.gz` download.
- The server token changes after the panel restarts.
- The published ZXP installs and is removed with UPIA.
