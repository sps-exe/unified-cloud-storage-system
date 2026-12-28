/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['"Archivo Variable"', 'Arial', 'sans-serif'] },
      // A container port: yellow and blue are near opposites, vermilion completes the primary triad.
      colors: {
        ink: { DEFAULT: '#101b3a', soft: '#44506f', line: '#c3cde0' },
        signal: { DEFAULT: '#ffc21a', deep: '#f0a900' },
        sea: { DEFAULT: '#1647c4', deep: '#0d318f', pale: '#cfe0ff' },
        crane: { DEFAULT: '#f0451e', deep: '#c42f0c', pale: '#ffd9cf' },
        quay: { DEFAULT: '#e6ecf5', deep: '#d3dcea' },
        go: { DEFAULT: '#0b7a4e', pale: '#c9f0dd' },
      },
    },
  },
  plugins: [],
};
