const path = require('path');

// Same setup as logseq-panes-mode: one UMD bundle in build/, CSS/SVG imported as strings.
module.exports = (_env, argv) => ({
  entry: './src/index.ts',
  devtool: argv.mode === 'development' ? 'eval-source-map' : false,
  output: {
    filename: 'index.js',
    path: path.resolve(__dirname, 'build'),
    clean: true,
    library: { type: 'umd', name: 'LogseqAiPanel' },
  },
  resolve: {
    extensions: ['.ts', '.js'],
    // Transformers.js recognizes this condition and chooses ONNX Runtime's
    // external-WASM build. The worker supplies the two local assets explicitly,
    // so the package never bakes in its CDN-oriented asyncify fallback.
    conditionNames: ['onnxruntime-web-use-extern-wasm', '...'],
    alias: {
      // The optional GPU worker is browser-only. These Node-only dependencies
      // may be installed transitively, but must never enter the plugin bundle.
      'onnxruntime-node': false,
      sharp: false,
    },
  },
  module: {
    rules: [
      { test: /\.ts$/, use: { loader: 'ts-loader', options: { transpileOnly: true } }, exclude: /node_modules/ },
      { test: /\.(css|svg)$/, type: 'asset/source' },
      {
        test: /ort-wasm-simd-threaded(?:\.asyncify)?\.(?:wasm|mjs)$/,
        type: 'asset/resource',
        generator: { filename: 'assets/[name][ext]' },
      },
    ],
  },
  performance: { hints: false },
});
