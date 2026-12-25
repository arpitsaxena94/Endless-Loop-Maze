# Endless Loop Maze — v1.0.0

Initial Android production-candidate release.

## Included
- Capacitor Android app wrapper (application ID: com.arpit.endlessloop).
- Purple-and-gold custom Android launcher icon generated during CI.
- Responsive desktop and mobile game shell with touch controls.
- Playwright smoke coverage for startup/canvas, 2D/3D view toggle, directional controls, portrait/landscape overflow, local save, and PWA manifest.
- GitHub Actions build from the `main` production branch.

## Build and verification
- Version code: 1
- Version name: 1.0.0
- Source branch: main
- Source commit: 8a9f16a80262ecf3d2b6e86b9f27c303ebe73836
- CI artifact: endless-loop-maze-v1.0.0-production-apk

## Signing note
The CI APK uses Android's debug signing configuration so it can be installed for testing. A persistent private release keystore is required before publishing on Google Play or distributing update-compatible production builds.
