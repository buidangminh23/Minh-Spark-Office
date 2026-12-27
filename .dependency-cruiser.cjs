module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-cross-editor-imports',
      severity: 'error',
      from: { path: '^src/editors/([^/]+)/' },
      to: { path: '^src/editors/[^/]+/', pathNot: '^src/editors/$1/' },
    },
    {
      name: 'no-lib-to-editors',
      severity: 'error',
      from: { path: '^src/lib/', pathNot: '^src/lib/editorModules\\.ts$' },
      to: { path: '^src/editors/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: {
      path: [
        '(^|/)node_modules/',
        '^dist/',
        '^src-tauri/',
        '^tests/',
        '(^|/)__tests__/',
        '\\.(test|spec)\\.[cm]?[jt]sx?$',
        '(^|/)generated/',
        '\\.(generated|gen)\\.[cm]?[jt]sx?$',
      ],
    },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.app.json' },
  },
};
