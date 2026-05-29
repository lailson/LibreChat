import React from 'react';
import { Settings } from 'lucide-react';

interface GearIconProps {
  className?: string;
}

const GearIcon: React.FC<GearIconProps> = ({ className = '' }) => (
  <Settings size={16} aria-hidden="true" className={className} />
);

export default GearIcon;
