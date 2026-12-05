# js-yaml 4.3.2 (vendored)

`js-yaml.js` is `package/dist/js-yaml.js` and `LICENSE` is `package/LICENSE` from the
npm tarball https://registry.npmjs.org/js-yaml/-/js-yaml-4.3.2.tgz (integrity
`sha512-SFNOvSJ+Dgf/9An904Yx+CgSlIPCkIpao4qo51lpee25TIRejdH3rhR4EZMGoNx3/TP3O+wzWuiTFl4sqbltzA==`,
the same as `node_modules/js-yaml` in `package-lock.json`). Copied byte for byte, unmodified.

It is here so `scripts/fx-quote-age.cjs` reads the pricing yaml with a real parser in jobs that
install nothing (the weekly cron and the `changes` job). `scripts/fx-quote-age.selftest.cjs`
pins the sha256 of both files; `tx.provider-cost.spec.ts` checks that the copy is byte-equal to
the installed `js-yaml` of the same version. To upgrade, replace both files from the new
tarball and update the version, hashes and this note in the same commit.
