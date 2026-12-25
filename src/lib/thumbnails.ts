/** Keep posters inside the owner's private prefix and outside the provider test listing. */
export function thumbnailPath(path: string): string {
  const cut = path.indexOf("/") + 1;
  const relative = path.slice(cut).replace(/^smoke-tests\//, "t/");
  return path.slice(0, cut) + "thumbs/" + relative + ".jpg";
}
