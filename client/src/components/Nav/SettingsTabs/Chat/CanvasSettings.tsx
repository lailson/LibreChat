import { useRecoilState } from 'recoil';
import { ArtifactModes } from 'librechat-data-provider';
import { Dropdown, InfoHoverCard, ESide } from '@librechat/client';
import { useLocalize } from '~/hooks';
import store from '~/store';

export const CanvasSettings = () => {
  const localize = useLocalize();
  const [artifactsMode, setArtifactsMode] = useRecoilState(store.artifactsMode);

  const canvasModeOptions = [
    { value: ArtifactModes.DEFAULT, label: localize('com_ui_canvas_mode_standard') },
    { value: ArtifactModes.SHADCNUI, label: localize('com_ui_canvas_mode_uikit') },
  ];

  return (
    <div className="pb-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <div id="canvas-mode-label">{localize('com_ui_canvas_mode')}</div>
          <InfoHoverCard side={ESide.Bottom} text={localize('com_nav_info_canvas_mode')} />
        </div>
        <Dropdown
          value={artifactsMode || ArtifactModes.DEFAULT}
          onChange={setArtifactsMode}
          options={canvasModeOptions}
          sizeClasses="w-[200px]"
          testId="canvas-mode-dropdown"
          className="z-[50]"
          aria-labelledby="canvas-mode-label"
        />
      </div>
    </div>
  );
};
