# Changelog

## [0.12.5](https://github.com/guneet-xyz/mon/compare/v0.12.4...v0.12.5) (2027-01-01)


### Bug Fixes

* **website:** pick units after rounding sizes and latencies ([#134](https://github.com/guneet-xyz/mon/issues/134)) ([715cbed](https://github.com/guneet-xyz/mon/commit/715cbedab65144a4ce09a05e1ec9932b030cd2e2)), closes [#133](https://github.com/guneet-xyz/mon/issues/133)

## [0.12.4](https://github.com/guneet-xyz/mon/compare/v0.12.3...v0.12.4) (2026-12-26)


### Bug Fixes

* **deps:** patch es-toolkit code injection vulnerability ([#127](https://github.com/guneet-xyz/mon/issues/127)) ([a5c90d7](https://github.com/guneet-xyz/mon/commit/a5c90d7fe10fe6fd28e258addc85cd1833f6e914)), closes [#126](https://github.com/guneet-xyz/mon/issues/126)
* **deps:** patch semver range-parsing denial of service ([#130](https://github.com/guneet-xyz/mon/issues/130)) ([bb77698](https://github.com/guneet-xyz/mon/commit/bb77698c1b0c2bc593fb49e79741fc8c78914b33)), closes [#129](https://github.com/guneet-xyz/mon/issues/129)

## [0.12.3](https://github.com/guneet-xyz/mon/compare/v0.12.2...v0.12.3) (2026-12-23)


### Bug Fixes

* **deps:** patch parse5 denial-of-service vulnerability ([#122](https://github.com/guneet-xyz/mon/issues/122)) ([9c33989](https://github.com/guneet-xyz/mon/commit/9c3398949c003dd453fa9cb525d7d14c68b02d8d)), closes [#121](https://github.com/guneet-xyz/mon/issues/121)
* **docs:** ship the search index in the docs image ([#125](https://github.com/guneet-xyz/mon/issues/125)) ([011ebc9](https://github.com/guneet-xyz/mon/commit/011ebc9c74926d5fe47b53faa210cd6740c9853a)), closes [#124](https://github.com/guneet-xyz/mon/issues/124)

## [0.12.2](https://github.com/guneet-xyz/mon/compare/v0.12.1...v0.12.2) (2026-12-20)


### Performance Improvements

* **website:** index per-commit latest timestamps for O(limit) GitHub commit history ([#119](https://github.com/guneet-xyz/mon/issues/119)) ([d761fba](https://github.com/guneet-xyz/mon/commit/d761fba74557ba0965b63f86f7279a4daf664856))

## [0.12.1](https://github.com/guneet-xyz/mon/compare/v0.12.0...v0.12.1) (2026-12-19)


### Performance Improvements

* **website:** bound join and sort in getGithubCommitHistory ([#116](https://github.com/guneet-xyz/mon/issues/116)) ([b7f2943](https://github.com/guneet-xyz/mon/commit/b7f294316051b641f186b92830f48e3e85df0185))
* **website:** eliminate duplicate periodic Server Action refetches on monitor detail page ([#115](https://github.com/guneet-xyz/mon/issues/115)) ([8e1854e](https://github.com/guneet-xyz/mon/commit/8e1854e081f2748ef098c42ca27d80ad8d4ec55c))

## [0.12.0](https://github.com/guneet-xyz/mon/compare/v0.11.3...v0.12.0) (2026-12-17)


### Features

* **website:** add details chrome tile, Details navbar, and dense /details overview ([#111](https://github.com/guneet-xyz/mon/issues/111)) ([c8d9776](https://github.com/guneet-xyz/mon/commit/c8d9776cf080c8e44b6790d78a0325ee9aa8cd4e))
* **website:** add full monitor detail page, unlocked telemetry, uptime ribbon, and notification deep-links ([#112](https://github.com/guneet-xyz/mon/issues/112)) ([39fb2f4](https://github.com/guneet-xyz/mon/commit/39fb2f4e8211441d984b7674256896a6dbf2b31c))
* **website:** preload board snapshot via SSR and batched SQL queries ([#109](https://github.com/guneet-xyz/mon/issues/109)) ([290810d](https://github.com/guneet-xyz/mon/commit/290810de19f51b4b64bf7a015450672e196ebe03))

## [0.11.3](https://github.com/guneet-xyz/mon/compare/v0.11.2...v0.11.3) (2026-12-16)


### Performance Improvements

* **website:** bound mon_github_ping scans in GitHub latest-runs queries ([#104](https://github.com/guneet-xyz/mon/issues/104)) ([b620f1f](https://github.com/guneet-xyz/mon/commit/b620f1f7fa026aa0d1013d05a308b2f7e5139b0c)), closes [#103](https://github.com/guneet-xyz/mon/issues/103)

## [0.11.2](https://github.com/guneet-xyz/mon/compare/v0.11.1...v0.11.2) (2026-12-15)


### Bug Fixes

* **agent:** enforce request/ping timeouts and redact skipped job logs ([#99](https://github.com/guneet-xyz/mon/issues/99)) ([8cbde59](https://github.com/guneet-xyz/mon/commit/8cbde5914fb8d7525004510045476b0498b767b6))
* **docker:** run all images as non-root and trim agent packages ([#96](https://github.com/guneet-xyz/mon/issues/96)) ([cfea90a](https://github.com/guneet-xyz/mon/commit/cfea90aeb0db746e472ed03bf3780f6ddc546c7f))
* **test:** clean up test DB volumes and stabilize github-success E2E ([#100](https://github.com/guneet-xyz/mon/issues/100)) ([8c51180](https://github.com/guneet-xyz/mon/commit/8c511807aa3eb9c46af9dc141db13697733b2c4e)), closes [#83](https://github.com/guneet-xyz/mon/issues/83)
* **website:** enforce agent tile-assignment authz on all ping ingest endpoints ([#98](https://github.com/guneet-xyz/mon/issues/98)) ([7690b01](https://github.com/guneet-xyz/mon/commit/7690b01e6f1bd94fdcdecec902b812269a974991)), closes [#89](https://github.com/guneet-xyz/mon/issues/89)


### Performance Improvements

* **db:** add composite (key, timestamp) indexes on all ping tables ([#101](https://github.com/guneet-xyz/mon/issues/101)) ([cc6d869](https://github.com/guneet-xyz/mon/commit/cc6d8695d707248782f99aea187c6a00a8d8be45))
* **website:** aggregate 30d history in SQL and deduplicate monitor/notification queries ([#102](https://github.com/guneet-xyz/mon/issues/102)) ([6aa02aa](https://github.com/guneet-xyz/mon/commit/6aa02aa010da70c37796e9be3c0edabcc8f85ecf))

## [0.11.1](https://github.com/guneet-xyz/mon/compare/v0.11.0...v0.11.1) (2026-12-10)


### Bug Fixes

* **deps:** patch vulnerable npm dependencies ([#87](https://github.com/guneet-xyz/mon/issues/87)) ([cff6b02](https://github.com/guneet-xyz/mon/commit/cff6b022ba12b77f58257d40ce8cf9b70f313a40))

## [0.11.0](https://github.com/guneet-xyz/mon/compare/v0.10.1...v0.11.0) (2026-11-21)


### Features

* agents check each monitor at its own interval ([#81](https://github.com/guneet-xyz/mon/issues/81)) ([3f5ead0](https://github.com/guneet-xyz/mon/commit/3f5ead03ce55fde59c2bfa3550e1463100d18a9f))
* link monitor dialogs to the site or repo, fix the docs demo link ([#75](https://github.com/guneet-xyz/mon/issues/75)) ([1c6eeb0](https://github.com/guneet-xyz/mon/commit/1c6eeb0a15898fdb514fe777d7b2d98eb93d46a7))
* notify on monitor state changes via ntfy or a webhook ([#80](https://github.com/guneet-xyz/mon/issues/80)) ([b1774db](https://github.com/guneet-xyz/mon/commit/b1774db768484c1efa5eaaf4ecf5926ecae9f57d))
* **website:** make problems readable at a glance on tiles and groups ([#82](https://github.com/guneet-xyz/mon/issues/82)) ([574e55e](https://github.com/guneet-xyz/mon/commit/574e55e93caa938c7bb9c53eda79f34c67aa5321))


### Bug Fixes

* keep the last good config when the config file is invalid ([#79](https://github.com/guneet-xyz/mon/issues/79)) ([9fd21d0](https://github.com/guneet-xyz/mon/commit/9fd21d052ea3857d7299f2b2463b4083dfeb34a4))
* only return GitHub check runs for configured GitHub tiles ([#76](https://github.com/guneet-xyz/mon/issues/76)) ([836b12a](https://github.com/guneet-xyz/mon/commit/836b12a7be5c4b2a5fc39c4b032f75b4a9622674))
* **website:** clearer monitor dialogs: stale values, light mode, wording, uptime coverage ([#84](https://github.com/guneet-xyz/mon/issues/84)) ([bbfffd0](https://github.com/guneet-xyz/mon/commit/bbfffd049a196b4b90516a52f4ecf25befc80c71))

## [0.10.1](https://github.com/guneet-xyz/mon/compare/v0.10.0...v0.10.1) (2026-11-16)


### Bug Fixes

* **deps:** resolve open Dependabot security alerts ([#70](https://github.com/guneet-xyz/mon/issues/70)) ([d56f04b](https://github.com/guneet-xyz/mon/commit/d56f04be0aec79230c441295ac74bbdb25ff8ac7)), closes [#69](https://github.com/guneet-xyz/mon/issues/69)

## [0.10.0](https://github.com/guneet-xyz/mon/compare/v0.9.0...v0.10.0) (2026-11-14)


### Features

* **agent:** read the token from AGENT_TOKEN_FILE ([#67](https://github.com/guneet-xyz/mon/issues/67)) ([d54356c](https://github.com/guneet-xyz/mon/commit/d54356c184d3189f731e2e322a71c7800b175e59)), closes [#66](https://github.com/guneet-xyz/mon/issues/66)

## [0.9.0](https://github.com/guneet-xyz/mon/compare/v0.8.0...v0.9.0) (2026-11-14)


### Features

* agent tiles report their machine's CPU, memory and disk ([#64](https://github.com/guneet-xyz/mon/issues/64)) ([adf4a33](https://github.com/guneet-xyz/mon/commit/adf4a33c941ca0f38db0d3700d45369a3e0f6dc5)), closes [#63](https://github.com/guneet-xyz/mon/issues/63)

## [0.8.0](https://github.com/guneet-xyz/mon/compare/v0.7.0...v0.8.0) (2026-11-13)


### Features

* record and present richer monitor data ([#61](https://github.com/guneet-xyz/mon/issues/61)) ([49d8964](https://github.com/guneet-xyz/mon/commit/49d8964cc12ba23c011cd9f621be8a353e27cf0f)), closes [#60](https://github.com/guneet-xyz/mon/issues/60)

## [0.7.0](https://github.com/guneet-xyz/mon/compare/v0.6.0...v0.7.0) (2026-11-13)


### Features

* nested groups, initial_state and expanded size bounds ([#58](https://github.com/guneet-xyz/mon/issues/58)) ([954dff3](https://github.com/guneet-xyz/mon/commit/954dff33d759e7bd8d651b8f0d831082abb590d1))

## [0.6.0](https://github.com/guneet-xyz/mon/compare/v0.5.0...v0.6.0) (2026-11-13)


### Features

* show full tile names when they fit ([#55](https://github.com/guneet-xyz/mon/issues/55)) ([bd8541c](https://github.com/guneet-xyz/mon/commit/bd8541c8478616edd2b8f1066be0bf707152bdf3))

## [0.5.0](https://github.com/guneet-xyz/mon/compare/v0.4.0...v0.5.0) (2026-11-12)


### Features

* expand groups in place with an animation ([#52](https://github.com/guneet-xyz/mon/issues/52)) ([d03fb8e](https://github.com/guneet-xyz/mon/commit/d03fb8ebb6253714bea740b02fd2833b957bdfab)), closes [#51](https://github.com/guneet-xyz/mon/issues/51)

## [0.4.0](https://github.com/guneet-xyz/mon/compare/v0.3.0...v0.4.0) (2026-11-12)


### Features

* expand group tiles into a subgrid ([#48](https://github.com/guneet-xyz/mon/issues/48)) ([eaea165](https://github.com/guneet-xyz/mon/commit/eaea16523af5b9f27ba5893590eeae79087caee0))

## [0.3.0](https://github.com/guneet-xyz/mon/compare/v0.2.1...v0.3.0) (2026-11-12)


### Features

* add group tiles ([#45](https://github.com/guneet-xyz/mon/issues/45)) ([497be64](https://github.com/guneet-xyz/mon/commit/497be649a1a3242f8a1552803acb8bf8d1e00f9b)), closes [#44](https://github.com/guneet-xyz/mon/issues/44)
