import type { Config } from 'tailwindcss';

export default {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#effaf6',
          100: '#d8f3e8',
          500: '#16a06b',
          600: '#0f8559',
          700: '#0d6a48',
          900: '#0a3d2b',
        },
      },
    },
  },
  plugins: [],
} satisfies Config;
