/** CSS module declarations for standalone consumers. */
declare module "*.module.css" {
  const classes: Record<string, string>
  export default classes
}

declare module "*.css"
