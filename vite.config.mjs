export default {
  // Relative asset URLs let the same build run at / on its own origin and under
  // /maoju/director/app/ inside the host without a second bundle.
  base: './',
  server: {
    watch: {
      // Build outputs and isolated test profiles are not application source.
      ignored: ['**/tmp/**', '**/output/**', '**/.audit/**', '**/release/**', '**/.local/**'],
    },
  },
};
