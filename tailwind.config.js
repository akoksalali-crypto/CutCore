/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "var(--lc-bg)",
        panel: "var(--lc-panel)",
        "panel-alt": "var(--lc-panel-alt)",
        surface: "var(--lc-surface)",
        border: "var(--lc-border)",
        text: "var(--lc-text)",
        muted: "var(--lc-muted)",
        accent: "var(--lc-accent)",
        danger: "var(--lc-danger)",
      },
    },
  },
  plugins: [],
};
