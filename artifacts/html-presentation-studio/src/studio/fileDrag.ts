/**
 * True when a drag carries files from outside the page, such as a file manager or the desktop.
 * Drags that start inside the studio (reordering slides, text, links) never include files, so
 * they must not open the "drop files into the project" overlay.
 */
export function carriesFiles(dataTransfer: { types?: ArrayLike<string> } | null | undefined) {
  return !!dataTransfer?.types && Array.from(dataTransfer.types).includes('Files');
}
