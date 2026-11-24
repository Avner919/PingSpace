import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {resolve} from 'node:path';
// Frontend-only server: browser tests must never connect to cloud databases.
export default defineConfig({cacheDir:'.artifacts/ui-vite-cache',plugins:[react(),tailwindcss()],resolve:{alias:{'@':resolve('src')}},server:{fs:{deny:['.env','.env.*','**/.git/**','**/.data/**']}}});
