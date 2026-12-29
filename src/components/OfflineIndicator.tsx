import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed top-16 right-4 z-50 flex items-center gap-2 rounded-xl bg-[#1C2420] text-white px-3.5 py-2 text-xs font-medium shadow-md"
    >
      <WifiOff className="w-3.5 h-3.5 text-[#A7F3D0] shrink-0" />
      <span>Đang ngoại tuyến — Vẫn quét và xử lý PDF bình thường</span>
    </div>
  );
};
