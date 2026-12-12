/** @type {import('tailwindcss').Config} */
// Tailwind is compiled at build time (it used to be loaded from cdn.tailwindcss.com at
// runtime, which left the app unstyled on slow networks and older Android WebViews).
const themeBgs = ['[#0b1221]', '[#fffbf2]', '[#1a1408]', '[#020617]'];
const accents = ['amber', 'orange', 'yellow', 'indigo'];
const accentTexts = ['text-amber-400', 'text-orange-600', 'text-yellow-400', 'text-indigo-400'];
const mains = ['text-amber-50', 'text-[#4a4036]', 'text-amber-100', 'text-slate-200'];
const accentBgs = ['bg-amber-500', 'bg-orange-500', 'bg-yellow-500', 'bg-indigo-500'];

export default {
  content: ['./index.html', './*.{ts,tsx}', './components/**/*.{ts,tsx}', './contexts/**/*.{ts,tsx}', './services/**/*.{ts,tsx}'],
  // Classes that are assembled from theme values at runtime.
  safelist: [
    ...themeBgs.flatMap((b) => [`via-${b}/50`, `to-${b}`]),
    ...accents.flatMap((a) => [`ring-${a}-500`, `focus:border-${a}-400`, `focus:border-${a}-600`]),
    ...accentTexts.flatMap((t) => [`hover:${t}`, `group-hover:${t}`]),
    ...mains.map((t) => `hover:${t}`),
    ...accentBgs.map((b) => `[&::-webkit-slider-thumb]:${b}`),
  ],
  theme: {
    extend: {
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'slide-up': { from: { transform: 'translateY(1rem)', opacity: '0' }, to: { transform: 'none', opacity: '1' } },
      },
      animation: {
        'fade-in': 'fade-in 0.3s ease-out',
        'slide-up': 'slide-up 0.3s ease-out',
      },
    },
  },
  plugins: [],
};
