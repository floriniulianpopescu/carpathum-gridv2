// Vite asset/worker URL imports (resolved by the app's Vite build).
declare module "*?worker&url" {
  const url: string;
  export default url;
}
