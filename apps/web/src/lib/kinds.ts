import { File, FileArchive, FileAudio, FileImage, FileText, FileVideo, Lock } from '../components/icons';

const mimeByName = (name: string) =>
  /\.(png|jpe?g|gif|webp|svg)$/i.test(name) ? 'image/x' : /\.(mp4|mov|webm|mkv|iso)$/i.test(name) ? 'video/x' : /\.(wav|mp3|m4a|flac|ogg)$/i.test(name) ? 'audio/x'
  : /\.(zip|tar|7z|rar|gz)$/i.test(name) ? 'application/zip' : /\.(pdf|txt|md|docx?|json)$/i.test(name) ? 'text/x' : '';

/** Each kind of file has its own container colour, everywhere in the app. */
export function kindOf(name: string, mime = mimeByName(name)) {
  if (name.endsWith('.enc')) return { label: 'Locked file', color: '#101b3a', text: '#ffffff', Icon: Lock };
  if (mime.startsWith('image/')) return { label: 'Image', color: '#ff8fb0', text: '#101b3a', Icon: FileImage };
  if (mime.startsWith('video/')) return { label: 'Video', color: '#ff7a4d', text: '#101b3a', Icon: FileVideo };
  if (mime.startsWith('audio/')) return { label: 'Audio', color: '#4fd3a2', text: '#101b3a', Icon: FileAudio };
  if (/zip|tar|7z|rar/.test(mime)) return { label: 'Archive', color: '#ffc21a', text: '#101b3a', Icon: FileArchive };
  if (/pdf|text|word|document|json/.test(mime)) return { label: 'Document', color: '#8fc1ff', text: '#101b3a', Icon: FileText };
  return { label: 'File', color: '#c3cde0', text: '#101b3a', Icon: File };
}

/** Hull colours, in the order the drives were connected. */
const HULLS = ['#12a06b', '#ffffff', '#ff8fb0', '#ff7a1a', '#8fd0ff', '#9be3c8', '#101b3a', '#ffe08a'];
export const hullColor = (index: number) => HULLS[Math.max(0, index) % HULLS.length]!;
