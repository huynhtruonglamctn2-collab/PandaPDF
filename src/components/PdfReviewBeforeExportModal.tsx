import React, { useEffect, useState } from 'react';
import { ToolId } from '../types';
import { PdfReviewStudio } from './PdfReviewStudio';
import { StepItem } from './StepFlowBar';

export interface PendingPdfReview {
  blob: Blob;
  filename: string;
  extraNote?: string;
  password?: string;
  skipThumb?: boolean;
}

interface PdfReviewBeforeExportModalProps {
  pending: PendingPdfReview | null;
  steps?: StepItem[];
  currentStep?: number;
  backButtonLabel?: string;
  onStepClick?: (stepId: number) => void;
  onCancelBackToEdit: () => void;
  onConfirmExport: (
    finalFilename: string,
    pageCount: number,
    firstThumb: string,
    editedBlob?: Blob
  ) => Promise<void>;
  currentToolId?: ToolId;
  onSelectNextTool?: (
    nextToolId: ToolId,
    finalFilename: string,
    pageCount: number,
    firstThumb: string,
    editedBlob?: Blob
  ) => Promise<void>;
}

export const PdfReviewBeforeExportModal: React.FC<PdfReviewBeforeExportModalProps> = ({
  pending,
  steps,
  currentStep = 3,
  backButtonLabel = 'Tùy chỉnh',
  onStepClick,
  onCancelBackToEdit,
  onConfirmExport,
  currentToolId,
  onSelectNextTool,
}) => {
  const [filenameDraft, setFilenameDraft] = useState('');

  useEffect(() => {
    if (pending) {
      setFilenameDraft(pending.filename.replace(/\.pdf$/i, ''));
    }
  }, [pending]);

  if (!pending) return null;

  return (
    <PdfReviewStudio
      open={!!pending}
      sourceBlob={pending.blob}
      filename={filenameDraft}
      onChangeFilename={setFilenameDraft}
      extraNote={pending.extraNote}
      password={pending.password}
      optionsButtonLabel="Đổi tên"
      backEditLabel={`Quay lại: ${backButtonLabel}`}
      backButtonLabel={backButtonLabel}
      steps={
        steps || [
          { id: 1, label: 'Chọn tệp', shortLabel: '1. Tệp' },
          { id: 2, label: 'Tùy chỉnh', shortLabel: '2. Chỉnh' },
          { id: 3, label: 'Công cụ tiếp theo', shortLabel: '3. Tiếp theo' },
        ]
      }
      currentStep={currentStep}
      onStepClick={onStepClick}
      onBackToEdit={() => onCancelBackToEdit()}
      currentToolId={currentToolId}
      onSelectNextTool={
        onSelectNextTool
          ? async (nextToolId, { blob, cleanFileName, pageCount, firstThumb, wasEdited }) => {
              await onSelectNextTool(
                nextToolId,
                cleanFileName,
                pageCount,
                firstThumb,
                wasEdited ? blob : undefined
              );
            }
          : undefined
      }
      onConfirmExport={async ({ blob, cleanFileName, pageCount, firstThumb, wasEdited }) => {
        await onConfirmExport(
          cleanFileName,
          pageCount,
          firstThumb,
          wasEdited ? blob : undefined
        );
      }}
    />
  );
};
