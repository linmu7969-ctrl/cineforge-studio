/* */

/* */
export const DIRECTOR_TELEMETRY_EVENT_CAMERA_UPDATE =
  "cineforge.canvas.director.camera.update";

/* */
export type DirectorTelemetrySettingName = "aspect_ratio" | "reference_line";

/* */
export interface DirectorTelemetryCameraUpdateEvent {
  e: typeof DIRECTOR_TELEMETRY_EVENT_CAMERA_UPDATE;
  var: {
    camera_uuid: string;
    setting_name: DirectorTelemetrySettingName;
    setting_value: string | number | null;
    operation_source: "right_panel";
  };
}

/* */
export const DIRECTOR_TELEMETRY_OPERATION_SOURCE = "right_panel" as const;

/* */
export function buildDirectorCameraUpdateEvent(input: {
  cameraId: string;
  settingName: DirectorTelemetrySettingName;
  settingValue: string | number | null;
}): DirectorTelemetryCameraUpdateEvent {
  return {
    e: DIRECTOR_TELEMETRY_EVENT_CAMERA_UPDATE,
    var: {
      camera_uuid: input.cameraId,
      setting_name: input.settingName,
      setting_value: input.settingValue,
      operation_source: DIRECTOR_TELEMETRY_OPERATION_SOURCE,
    },
  };
}

/* */
export function resolveDirectorTelemetryCameraId(
  cameras: readonly { id: string }[],
  activeCameraId: string | null | undefined,
): string | null {
  if (
    activeCameraId &&
    cameras.some((camera) => camera.id === activeCameraId)
  ) {
    return activeCameraId;
  }
  return cameras[0]?.id ?? null;
}

/** ★ 本地事件日志的上限（★ 免得无限增长）。 */
export const DIRECTOR_TELEMETRY_LOG_LIMIT = 50;
