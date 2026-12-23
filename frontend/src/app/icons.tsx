import type {ReactNode} from "react";

const paths = {
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  text: "M6 3h8l4 4v14H6zM9 11h6M9 14h6M9 17h4",
  code: "M9 8l-5 4 5 4M15 8l5 4-5 4",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4",
  video: "M4 6h11v12H4zM15 10l5-3v10l-5-3",
  audio: "M9 18V5l10-2v13M9 18a3 2 0 11-6 0 3 2 0 016 0zM19 16a3 2 0 11-6 0 3 2 0 016 0z",
  model: "M12 3l8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.500 8-4.500M12 12v9",
  archive: "M5 4h14v16H5zM12 4v2m0 2v2m0 2v2m-1 2h2v3h-2z",
  table: "M4 5h16v14H4zM4 10h16M4 15h16M10 5v14",
  folder: "M3 6.500A1.500 1.500 0 014.500 5H9l2 2.500h8.500A1.500 1.500 0 0121 9v8.500a1.500 1.500 0 01-1.500 1.500h-15A1.500 1.500 0 013 17.500z",
  chevron: "M9.500 6.500l5.500 5.500-5.500 5.500",
  sidebar: "M3.500 5h17v14h-17zM9 5v14",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l4.500 4.500",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  check: "M5 12.500l4.500 4.500L19 7",
  link: "M10 14a4 4 0 005.700 0l3-3a4 4 0 00-5.700-5.700l-1 1M14 10a4 4 0 00-5.700 0l-3 3a4 4 0 005.700 5.700l1-1",
  reload: "M20 11a8 8 0 10-2 6M20 5v6h-6",
  open: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  download: "M12 4v11m-5-5l5 5 5-5M5 20h14",
  upload: "M12 15V4m-5 5l5-5 5 5M5 20h14",
  expand: "M7 9l5-5 5 5M7 15l5 5 5-5",
  collapse: "M7 4l5 5 5-5M7 20l5-5 5 5",
  share: "M12 15V3.500M8 7l4-4 4 4M7 11H5v9.500h14V11h-2",
  more: "M5.500 12h.01M12 12h.01M18.500 12h.01",
  close: "M6 6l12 12M18 6L6 18",
  keyboard: "M3 6.500h18v11H3zM7 10h.01M12 10h.01M17 10h.01M8 14h8",
  sun: "M12 16a4 4 0 100-8 4 4 0 000 8zM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400",
  moon: "M20 14.500A8.500 8.500 0 019.500 4a8.500 8.500 0 1010.500 10.500z",
  auto: "M4 5h16v11H4zM9 20h6M12 16v4",
} as const;
export type IconName = keyof typeof paths;

export const Icon = ({name, className = ""}: {name: IconName; className?: string}): ReactNode => (
  <svg className={"icon " + className} viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} pathLength={1}/></svg>
);

const groups: Partial<Record<IconName, string>> = {
  text: "md markdown txt pdf docx rst doc dot rtf odt ott ppt pptx pptm pps ppsx pot potx odp epub fb2 mobi azw azw3 prc eml emlx msg mbox ics vcf",
  code: "py js mjs ts jsx tsx json css scss html htm sh go rs c cpp h hpp java kt rb php swift lua sql toml yaml yml xml ipynb vue svelte jsonl ndjson plist mmd",
  image: "png jpg jpeg gif webp svg avif bmp ico heic heif tif tiff psd psb jxl jp2 j2k tga dds hdr exr ppm pgm pbm pnm pam pfm pcx qoi icns xbm dcm cbz "
    + "cr2 cr3 nef arw dng orf rw2 raf pef srw sketch xd fig kra ora procreate afdesign afphoto afpub dxf dwg geojson topojson gpx kml shp",
  video: "mp4 webm mov m4v ogv mkv avi",
  audio: "mp3 wav ogg m4a flac aac opus",
  model: "stl obj glb gltf ply 3mf step stp iges igs brep fcstd ifc fbx dae 3ds amf wrl lwo kmz usd usda usdc usdz vox drc vtk vtp pcd off splat las laz bvh "
    + "pdb mol sdf cif xyz gcode blend f3d sldprt sldasm ipt iam skp 3dm",
  archive: "zip jar whl tar tgz tbz tbz2 txz gz bz2 xz zst 7z rar iso deb rpm cab apk ipa war aar crx xpi vsix nupkg cpio ar a",
  table: "csv tsv xlsx xlsm xls ods sqlite sqlite3 db parquet pq arrow feather h5 hdf5 nc mat npy npz safetensors gguf",
};
/** Those of them that are plain text, so their contents can be copied. */
const written = new Set(("md markdown txt rst rtf eml mbox ics vcf fb2 csv tsv svg xbm dxf geojson topojson gpx kml obj gltf ply step stp iges igs brep ifc dae amf wrl usda off "
  + "vtk vtp pcd bvh pdb mol sdf cif xyz gcode").split(" "));
const bytes = /\.(ttf|otf|woff2?|exe|bin|dmg|so|dylib|dll|pyc|torrent)$/i;
const byExtension = new Map(Object.entries(groups).flatMap(([icon, list]) =>
  list.split(" ").map(ext => [ext, icon as IconName] as const)));

const extension = (path: string) => path.slice(path.lastIndexOf(".") + 1).toLowerCase();
export const isText = (path: string) => {
  const ext = extension(path), kind = byExtension.get(ext);
  return written.has(ext) || (!bytes.test(path) && (!kind || kind === "code"));
};

export const fileIcon = (path: string): IconName => path.endsWith("/") ? "folder" : byExtension.get(extension(path)) ?? "file";

export function FileIcon({path}: {path: string}) {
  const name = fileIcon(path);
  return <Icon name={name} className={"kind-" + name}/>;
}
