import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import postcssNested from "postcss-nested";

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue()],
  root: "./demo",
  server: {
    host: true,
  },
  css: {
    postcss: {
      plugins: [postcssNested()],
    },
  },
  resolve: {
    extensions: ['.mjs', '.js', '.ts', '.jsx', '.tsx', '.json'],
    alias: {
      '@': '/Users/xianhao/Desktop/remoteWork/project/Swan/vue-echarts/src',
      'vue': '/Users/xianhao/Desktop/remoteWork/project/Swan/vue-echarts/node_modules/vue',
      '@vueuse/core': '/Users/xianhao/Desktop/remoteWork/project/Swan/vue-echarts/node_modules/@vueuse/core',
      'echarts': '/Users/xianhao/Desktop/remoteWork/project/Swan/vue-echarts/node_modules/echarts',
      '@vercel/analytics': '/Users/xianhao/Desktop/remoteWork/project/Swan/vue-echarts/node_modules/@vercel/analytics'
    }
  },
  optimizeDeps: {
    include: ['vue', '@vueuse/core', 'echarts', '@vercel/analytics']
  }
});
