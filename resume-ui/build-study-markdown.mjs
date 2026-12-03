import {readFile, realpath, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--deps');
const deps = arg < 0 ? root : path.resolve(process.argv[arg + 1]);
const require = createRequire(path.join(deps,'package.json'));
const {build} = createRequire(require.resolve('vite/package.json'))('esbuild');
const out = path.join(root,'../interview_bank/assets');
const result = await build({
  absWorkingDir:deps,
  stdin:{contents:"export {createMarkdownExit} from 'markdown-exit';",resolveDir:deps},
  outfile:path.join(out,'markdown-parser.js'),
  bundle:true, minify:true, format:'iife', globalName:'MioraMarkdownParser',
  legalComments:'eof', metafile:true,
  plugins:[{name:'resolve-installed-packages',setup(builder) {
    builder.onResolve({filter:/^[a-z][\w.-]*(?:\/|$)/}, async args => {
      const resolve = path.isAbsolute(args.importer) ? createRequire(args.importer).resolve : require.resolve;
      return {path:await realpath(resolve(args.path))};
    });
  }}],
  banner:{js:'/* Generated from the resume editor\'s markdown-exit dependency. See markdown-parser.LICENSE.txt. */'}
});

const packages = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  if (input === '<stdin>') continue;
  let dir = path.dirname(await realpath(path.resolve(deps,input)));
  while (dir !== path.dirname(dir)) {
    let metadata;
    try {metadata = JSON.parse(await readFile(path.join(dir,'package.json'),'utf8'));}
    catch (error) {if (error.code !== 'ENOENT') throw error;}
    if (metadata?.name && metadata.version) {
      packages.set(metadata.name,{dir,version:metadata.version});
      break;
    }
    dir = path.dirname(dir);
  }
}
const notices = [];
for (const [name, {dir,version}] of [...packages].sort(([a],[b]) => a.localeCompare(b))) {
  let license;
  for (const file of ['LICENSE','LICENSE.txt','LICENSE.md','LICENSE-MIT.txt']) {
    try {license = await readFile(path.join(dir,file),'utf8'); break;}
    catch (error) {if (error.code !== 'ENOENT') throw error;}
  }
  if (!license) throw new Error('License file is missing for ' + name);
  notices.push(name + ' ' + version + '\n\n' + license.trim());
}
await writeFile(path.join(out,'markdown-parser.LICENSE.txt'),notices.join('\n\n---\n\n') + '\n');
