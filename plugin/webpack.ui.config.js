const path = require('path');

/**
 * A browser-only fixture bundle for Playwright. It imports the real panel classes and CSS, but
 * replaces the bridge with deterministic in-memory state so visual tests need neither Logseq nor
 * a running local model.
 */
module.exports = () => ({
  entry: './test/ui/harness.ts',
  devtool: 'source-map',
  output: {
    filename: 'ui-harness.js',
    path: path.resolve(__dirname, 'node_modules/.cache/lsai-ui'),
    clean: true,
  },
  resolve: { extensions: ['.ts', '.js'] },
  module: {
    rules: [
      {
        test: /\.ts$/,
        use: { loader: 'ts-loader', options: { configFile: 'tsconfig.ui.json', transpileOnly: true } },
        exclude: /node_modules/,
      },
      { test: /\.(css|svg)$/, type: 'asset/source' },
    ],
  },
  performance: { hints: false },
});
