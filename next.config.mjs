import { fileURLToPath } from 'node:url'
export default {
  outputFileTracingRoot: fileURLToPath(new URL('.', import.meta.url)),
  devIndicators: false,
  distDir: process.env.ROOTNET_BROWSER_TEST ? '.next-test' : '.next',
}
