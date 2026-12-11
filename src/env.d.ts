// esbuild bundles .css imports as plain strings (see build.mjs).
declare module "*.css" {
  const css: string;
  export default css;
}
