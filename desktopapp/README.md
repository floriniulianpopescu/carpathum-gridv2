# Carpathum Grid desktop

Tauri 2 + React. Spec: [SPEC.md](SPEC.md). Talks only to the public API; holds no secrets.

## Run (development)
1. API: `cd ../serverapp && bun run api` (with `CORS_ORIGINS` including `http://localhost:1420`, the default).
2. A user: `cd ../serverapp && bun run scripts/create-user.ts you@example.com "Your Name" analyst` (add `--mask-unlisted` for demo laptops). The password is printed once.
3. App: `bun run tauri dev` → **Sign in** opens your browser.

## Build
`bunx tauri build --bundles deb,appimage` (Linux) · Windows bundles are built in CI on tag `desktop-v*`.
Unsigned until code-signing certificates exist (SPEC DO2). The updater is wired later and is off.
