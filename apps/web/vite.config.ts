import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Env (VITE_API_URL) comes from the repo-root .env shared with the backend.
export default defineConfig({ plugins: [react()], envDir: '../..' });
