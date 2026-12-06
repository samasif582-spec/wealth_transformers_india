const ts = require('typescript');
const { pathToFileURL } = require('url');

module.exports = {
  process(sourceText, sourcePath) {
    const patched = sourceText.includes('import.meta.url')
      ? sourceText.replace(/import\.meta\.url/g, JSON.stringify(pathToFileURL(sourcePath).href))
      : sourceText;
    const result = ts.transpileModule(patched, {
      fileName: sourcePath,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        allowJs: true,
        esModuleInterop: true,
      },
    });
    return { code: result.outputText, map: result.sourceMapText };
  },
};
