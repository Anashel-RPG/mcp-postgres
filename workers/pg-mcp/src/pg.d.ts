declare module 'pg' {
  // Minimal typing shim for the Workers environment build.
  // We intentionally keep this loose: runtime behavior is provided by `pg`,
  // and Cloudflare's bundling + nodejs_compat can make full typings brittle.
  export const Pool: any;
  export type Pool = any;
  export const Client: any;
  export type Client = any;
}


