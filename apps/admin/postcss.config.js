module.exports = {
  plugins: [
    {
      postcssPlugin: 'suzuri-playground-units',
      Declaration(decl) {
        // The host fixes html at 14px. Preserve Suzuri's 16px design units,
        // including its portaled menus, without changing utility class names.
        if (!decl.source?.input.file?.endsWith('/@suzuri/editor/dist/style.css')) return
        decl.value = decl.value.replace(/(-?(?:\d*\.)?\d+)rem\b/g, (_, value) => `${Number(value) * 16}px`)
      },
    },
    require('postcss-nested')(),
    require('postcss-preset-env')(),
  ],
}
