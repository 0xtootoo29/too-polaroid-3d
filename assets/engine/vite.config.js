export default {
  optimizeDeps: { entries: ["index.html"] },
  server: {
    watch: {
      ignored: ["**/.tmp/**", "**/dist/**"],
    },
  },
  build: { target: "es2022" },
};
