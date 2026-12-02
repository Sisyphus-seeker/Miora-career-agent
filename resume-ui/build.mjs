import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import fs from 'node:fs';
const root=path.dirname(fileURLToPath(import.meta.url));
const arg=process.argv.indexOf('--deps');
const deps=arg>=0 ? path.resolve(process.argv[arg+1]) : root;
const require=createRequire(path.join(deps,'package.json'));
const {build}=await import(pathToFileURL(require.resolve('vite')).href);
const react=(await import(pathToFileURL(require.resolve('@vitejs/plugin-react')).href)).default;
const tailwind=require('tailwindcss');
const {heroui}=require('@heroui/react');
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
// Keep PDF text extraction fully local, including CJK character maps and fonts.
function copyAssets(source,target){
  fs.mkdirSync(target,{recursive:true});
  for(const entry of fs.readdirSync(source,{withFileTypes:true})){
    const from=path.join(source,entry.name),to=path.join(target,entry.name);
    if(entry.isDirectory())copyAssets(from,to);else fs.copyFileSync(from,to);
  }
}
for(const folder of ['cmaps','standard_fonts','wasm']){
  copyAssets(path.join(deps,'node_modules/pdfjs-dist',folder),path.join(root,'public/pdfjs',folder));
}
const aliases=[{find:'@',replacement:path.join(root,'magic/src')}];
for(const name of Object.keys({...pkg.dependencies,...pkg.devDependencies})){
  if(name==='vite')continue;
  const target=path.join(deps,'node_modules',name);
  if(fs.existsSync(target))aliases.push({find:name,replacement:target});
}
const colors={};
for(const name of ['border','input','ring','background','foreground','primary','secondary','destructive','muted','accent','popover','card'])colors[name]=name==='primary'||['secondary','destructive','muted','accent','popover','card'].includes(name)?{DEFAULT:`hsl(var(--${name}))`,foreground:`hsl(var(--${name}-foreground))`}:`hsl(var(--${name}))`;
colors.baseFont='#212529';colors.subtitleFont='#212529';
await build({root,base:'/resume-editor/',configFile:false,cacheDir:path.join(root,'.cache'),
  plugins:[react()],resolve:{alias:aliases},
  css:{postcss:{plugins:[tailwind({content:[path.join(root,'**/*.{ts,tsx}').replaceAll('\\','/'),path.join(deps,'node_modules/@heroui/theme/dist/**/*.{js,ts,jsx,tsx}').replaceAll('\\','/')],darkMode:['class'],theme:{extend:{colors,borderRadius:{lg:'var(--radius)',md:'calc(var(--radius) - 2px)',sm:'calc(var(--radius) - 4px)'}}},plugins:[require('tailwindcss-animate'),heroui()]})]}},
  build:{outDir:path.join(root,'../interview_bank/resume-editor'),emptyOutDir:true,chunkSizeWarningLimit:1800,sourcemap:false,
    rollupOptions:{output:{manualChunks:{vendor:['react','react-dom','zustand'],editor:['@tiptap/react','@tiptap/starter-kit']}}}}
});
