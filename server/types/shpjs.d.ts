declare module 'shpjs' {
  import type { FeatureCollection } from 'geojson';
  function shp(input: Buffer | ArrayBuffer | Uint8Array): Promise<FeatureCollection | FeatureCollection[]>;
  export default shp;
}
