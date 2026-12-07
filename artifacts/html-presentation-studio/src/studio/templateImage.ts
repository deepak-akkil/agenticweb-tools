import { MAX_BACKGROUND_DATA_URL_LENGTH } from './deckTemplates';

const IMAGE_TYPE = /^image\/(?:png|jpeg|webp|gif|svg\+xml)$/i;
const MAX_SOURCE_BYTES = 25*1024*1024;
/** Files this small are embedded untouched; larger ones are scaled to a slide-sized image. */
const KEEP_AS_IS_BYTES = 600*1024;
const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1080;

export function readDataUrl(file:Blob,failure='The image could not be read.'):Promise<string> {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(reader.error||new Error(failure));
    reader.readAsDataURL(file);
  });
}

/**
 * Reads a background image for a template. The data URL is stored in the template and embedded in
 * slides, so photos are scaled down to slide size (1920 × 1080) instead of embedding the original.
 */
export async function prepareBackgroundImage(file:File):Promise<string> {
  if(!IMAGE_TYPE.test(file.type))throw new Error('Choose a PNG, JPEG, WebP, GIF, or SVG image.');
  if(file.size>MAX_SOURCE_BYTES)throw new Error('Choose an image under 25 MB.');
  const original=await readDataUrl(file,'The background image could not be read.');
  const vector=/svg|gif/i.test(file.type);
  if(vector||file.size<=KEEP_AS_IS_BYTES){
    if(original.length>MAX_BACKGROUND_DATA_URL_LENGTH)throw new Error('This image is too large to embed. Choose a smaller one.');
    return original;
  }
  let bitmap:ImageBitmap;
  try {bitmap=await createImageBitmap(file)}
  catch {throw new Error('This image could not be decoded. Choose a valid PNG, JPEG, or WebP file.')}
  try {
    const scale=Math.min(1,MAX_WIDTH/bitmap.width,MAX_HEIGHT/bitmap.height);
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const context=canvas.getContext('2d');
    if(!context)throw new Error('This browser could not resize the image.');
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const encoded=canvas.toDataURL(file.type==='image/jpeg'?'image/jpeg':'image/webp',0.86);
    const best=encoded.length<original.length?encoded:original;
    if(best.length>MAX_BACKGROUND_DATA_URL_LENGTH)throw new Error('This image is too large to embed even after resizing. Choose a smaller one.');
    return best;
  } finally {
    bitmap.close();
  }
}

/** Reads a logo as a data URL after checking its type and size. */
export async function prepareLogo(file:File):Promise<string> {
  if(!IMAGE_TYPE.test(file.type)||file.size>5*1024*1024)throw new Error('Choose a PNG, JPEG, WebP, GIF, or SVG logo under 5 MB.');
  return readDataUrl(file,'The logo could not be read.');
}
