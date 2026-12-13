import { defineConfig } from 'rolldown';

export default defineConfig({
  input: 'src/main.ts',
  output: {
    file: 'dist/index.js',
    format: 'esm',
    sourcemap: true,
  },
  external: ['pg', 'bcryptjs', 'jsonwebtoken', 'ws'],
  tsconfig: true,
});
