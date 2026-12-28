# Third-party notices

Flesh source and its original SVG artwork are covered by the [project license](LICENSE). This repository distributes source only. Dependencies, toolchains, model weights and compiled applications are installed separately.

## jose 6.3.1

The optional [jose package](https://github.com/panva/jose/tree/v6.3.1) verifies signed identity tokens and supports the test fixtures. The [lockfile](package-lock.json) pins its package and integrity digest. The following notice comes from [its license file](https://github.com/panva/jose/blob/v6.3.1/LICENSE.md).

```text
The MIT License (MIT)

Copyright (c) 2018 Filip Skokan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Blood 0.0.23 and Blood Browser 0.1.12

The [Blood release](https://github.com/anomalyco/blood/releases/tag/v0.0.23) supplies the compiler, standard library and runtime for local builds. If you distribute a compiled build, review the release's [third-party notices](https://github.com/anomalyco/blood/blob/v0.0.23/THIRD-PARTY-NOTICES.md) and [Unicode license](https://github.com/anomalyco/blood/blob/v0.0.23/UNICODE-LICENSE.txt) for the components you include.

The build installs [Blood Browser](https://github.com/context-dot-dev/blood-browser/releases/tag/v0.1.12) separately from the upstream Linux x64 release. Flesh checks the [archive digest](tools/browser.mjs) and [executable digest](host/renderer.mjs). The browser incorporates additional components under their respective licenses. Include the release's [complete notices](https://github.com/context-dot-dev/blood-browser/releases/download/v0.1.12/NOTICES.txt) with any redistribution of the binary.

The [Blood license](https://github.com/anomalyco/blood/blob/v0.0.23/LICENSE) and [Blood Browser license](https://github.com/context-dot-dev/blood-browser/blob/v0.1.12/LICENSE) have the same terms. The first copyright below applies to Blood and the second applies to Blood Browser.

```text
MIT License

Copyright (c) 2026 Anomaly
Copyright (c) 2026 Context.dev and Blood Browser contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Other software and services

Node.js, Clang, Bubblewrap, util-linux, Chromium and optional inference servers run as separate tools. Their licenses apply to their respective installations. Users supply their own models and accounts, each subject to their own terms. Flesh is an independent project.
