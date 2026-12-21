# Contributing

```bash
npm install
npm run build            # filter lists; then load extension/ in chrome://extensions
npm test                 # quick tests
npm run test:e2e         # real Chrome; first: npx @puppeteer/browsers install chrome@stable --path ~/.cache/puppeteer
npm run test:scriptlets  # if you changed scriptlets
npm run scan             # no keys or personal paths
```

- **An ad on one site?** It's usually best fixed in the list it belongs to, such as [EasyList](https://github.com/easylist/easylist) or [uAssets](https://github.com/uBlockOrigin/uAssets), so every blocker benefits. YouTube rules live in `extension/filters/youtube.txt`.
- **Code** is plain JavaScript with no build step, apart from the UI bundle (`npm run build:ui`).
- **Never** load code from the web, or let a download, shared fix or agent add scriptlets. The tests check this.
- By contributing you agree to license your work under GPL-3.0-or-later.

## Release

Set the same version in `package.json` and `extension/manifest.json`, commit, and push a tag such as `v1.0.1`. The release workflow builds `openshield.zip`, which is also the Chrome Web Store upload.
