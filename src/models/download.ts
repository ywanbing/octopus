export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'interrupted';

export type DownloadTask = {
  id: string;
  assetId: string;
  projectName: string;
  releaseTag: string;
  fileName: string;
  sourceId: string;
  sourceKind: string;
  sourceName: string | null;
  resolvedUrl: string;
  destinationPath: string;
  temporaryPath: string;
  status: DownloadStatus;
  bytesWritten: number;
  totalBytes: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};
