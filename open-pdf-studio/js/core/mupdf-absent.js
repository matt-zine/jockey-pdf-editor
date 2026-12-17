// Jockey's build leaves MuPDF (AGPL) out. It was only used to decode some
// image formats when a redaction covers them; that case now fails with this.
const absent = () => { throw new Error('Redacting over this kind of image is not available.'); };
export const Document = { openDocument: absent };
export const Image = function () { absent(); };
export const Pixmap = function () { absent(); };
export const ColorSpace = {};
export default { Document, Image, Pixmap, ColorSpace };
