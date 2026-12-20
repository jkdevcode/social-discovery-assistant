module.exports = {
  forbidden: [
    {
      name: 'no-circular-dependencies',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'domain-must-not-depend-on-outer-layers',
      severity: 'error',
      from: { path: '^src/domain/' },
      to: { path: '^src/(application|infrastructure|presentation|bootstrap)/' },
    },
    {
      name: 'application-must-not-depend-on-outer-layers',
      severity: 'error',
      from: { path: '^src/application/' },
      to: { path: '^src/(infrastructure|presentation|bootstrap)/' },
    },
    {
      name: 'infrastructure-must-not-depend-on-presentation-or-bootstrap',
      severity: 'error',
      from: { path: '^src/infrastructure/' },
      to: { path: '^src/(presentation|bootstrap)/' },
    },
    {
      name: 'presentation-must-not-depend-on-infrastructure-or-bootstrap',
      severity: 'error',
      from: { path: '^src/presentation/' },
      to: { path: '^src/(infrastructure|bootstrap)/' },
    },
    {
      name: 'bootstrap-is-the-only-composition-root',
      severity: 'error',
      from: { pathNot: '^src/(bootstrap/|main\\.ts$)' },
      to: { path: '^src/bootstrap/' },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    tsConfig: {
      fileName: 'tsconfig.json',
    },
    tsPreCompilationDeps: true,
  },
};
