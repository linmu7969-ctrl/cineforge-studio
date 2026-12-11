"""Read a saved workbench scene and render an independent RGB motion reference."""
import bpy
import json
import math
import os
import runpy
import sys

payload = json.loads(sys.argv[sys.argv.index('--') + 1])
source = runpy.run_path(payload['whiteboxScript'], init_globals={
    '_TUNSENG_INPUT': {'action': 'snapshot', 'blendPath': payload['blendPath'], 'shotId': payload['shotId']}
})
scene = source['current_scene']
if source['describe'](scene)['signature'] != payload['expectedSignature']:
    raise RuntimeError('Blender 场景已在工作台外更改，请先核对并保存白膜')
start, end, _ = source['sequence_range'](scene, payload.get('cameraPath'))
source_fps = scene.render.fps / scene.render.fps_base
duration = (end - start) / source_fps
if payload.get('durationSeconds') is not None:
    duration = min(duration, payload['durationSeconds'])
    end = start + duration * source_fps
if not 1 <= duration <= 15:
    raise RuntimeError('Wan3.0 运镜参考必须保留原速，时长须为 1–15 秒')
aspect_x, aspect_y = (float(n) for n in payload['aspect'].split(':'))
scale = max(640 / max(aspect_x, aspect_y), 240 / min(aspect_x, aspect_y))
width, height = (math.floor(n * scale / 2 + 0.5) * 2 for n in (aspect_x, aspect_y))
count = math.ceil(duration * 24 - 1e-8)
output = payload['output']
os.makedirs(output, exist_ok=True)
scene.render.engine = 'BLENDER_WORKBENCH'
shading = scene.display.shading
shading.light = 'STUDIO'
shading.show_shadows = True
shading.show_cavity = True
shading.cavity_type = 'BOTH'
shading.show_object_outline = True
scene.render.resolution_x, scene.render.resolution_y = width, height
scene.render.resolution_percentage = 100
scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1
scene.render.film_transparent = False
scene.render.use_compositing = False
scene.render.use_sequencer = False
scene.render.use_border = False
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
scene.render.image_settings.color_depth = '8'
scene.view_settings.view_transform = 'Standard'
poses = []
for index in range(count):
    frame = start + index * source_fps / 24
    scene.frame_set(math.floor(frame), subframe=frame % 1)
    evaluated = scene.camera.evaluated_get(bpy.context.evaluated_depsgraph_get())
    poses.append({'index': index, 'timeSeconds': index / 24, 'sourceFrame': frame,
                  'matrixWorld': [list(row) for row in evaluated.matrix_world], 'lensMm': evaluated.data.lens})
    scene.render.filepath = os.path.join(output, f'rgb-{index:05d}.png')
    bpy.ops.render.render(write_still=True, scene=scene.name)
answer = {'motion': {'startFrame': start, 'endFrame': end, 'fps': source_fps},
          'width': width, 'height': height, 'fps': 24, 'frameCount': count, 'durationSeconds': count / 24,
          'coordinateSystem': 'blender-world-z-up', 'poses': poses}
with open(os.path.join(output, 'camera-poses.json'), 'w', encoding='utf8') as file:
    json.dump(answer, file, ensure_ascii=False)
print('TUNSENG_WAN3_JSON=' + json.dumps(answer, ensure_ascii=True, separators=(',', ':')))
