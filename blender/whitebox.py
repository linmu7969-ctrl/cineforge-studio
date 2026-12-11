import bpy
import hashlib
import json
import math
import os
import re
import struct
import sys
from mathutils import Quaternion, Vector

payload = _TUNSENG_INPUT if '_TUNSENG_INPUT' in globals() else json.loads(sys.argv[sys.argv.index('--') + 1])


def rounded(values):
    return [round(float(v), 7) for v in values]


def quaternion(obj):
    q = obj.rotation_quaternion if obj.rotation_mode == 'QUATERNION' else obj.rotation_euler.to_quaternion()
    return rounded((q.x, q.y, q.z, q.w))


def geometry_digest(scene):
    digest = hashlib.sha256()
    for obj in sorted(scene.objects, key=lambda item: item.name):
        digest.update(obj.name.encode('utf-8'))
        digest.update(obj.type.encode('ascii'))
        digest.update(json.dumps([rounded(obj.location), quaternion(obj), rounded(obj.scale)]).encode())
        if obj.type == 'MESH':
            for vertex in obj.data.vertices:
                digest.update(struct.pack('<fff', *vertex.co))
            for polygon in obj.data.polygons:
                digest.update(str(tuple(polygon.vertices)).encode())
    return digest.hexdigest()


def action_curves(obj):
    data = obj.animation_data
    if not data or not data.action:
        return []
    action = data.action
    if hasattr(action, 'fcurves'):
        return list(action.fcurves)
    curves = []
    for layer in action.layers:
        for strip in layer.strips:
            bag = strip.channelbag(data.action_slot)
            if bag:
                curves.extend(bag.fcurves)
    return curves


def action_digest(scene):
    entries = []
    for obj in sorted(scene.objects, key=lambda item: item.name):
        for curve in action_curves(obj):
            for point in curve.keyframe_points:
                entries.append((obj.name, curve.data_path, curve.array_index, rounded(point.co), point.interpolation))
        if obj.type == 'CAMERA':
            for curve in action_curves(obj.data):
                for point in curve.keyframe_points:
                    entries.append((obj.name + '/camera-data', curve.data_path, curve.array_index, rounded(point.co), point.interpolation))
    return hashlib.sha256(json.dumps(entries, sort_keys=True).encode()).hexdigest()


def controls_at_current_frame(scene):
    controls = []
    for obj in sorted(scene.objects, key=lambda item: item.name):
        role = obj.get('tunseng_role')
        if role not in ('camera', 'actor', 'prop'):
            continue
        item = {'name': obj.name, 'role': role, 'position': rounded(obj.location),
                'quaternion': quaternion(obj), 'scale': rounded(obj.scale)}
        if role == 'camera':
            item['lens'] = round(float(obj.data.lens), 5)
        controls.append(item)
    return controls


def describe(scene):
    original_frame = scene.frame_current
    scene.frame_set(scene.frame_start)
    controls = controls_at_current_frame(scene)
    camera = scene.camera
    tracks = json.loads(scene.get('tunseng_tracks', '{}'))
    state = {'shotId': scene.get('tunseng_shot'), 'camera': camera.name if camera else None,
             'objects': controls, 'frameStart': scene.frame_start, 'frameEnd': scene.frame_end,
             'fps': scene.render.fps if scene.render.fps_base == 1 else scene.render.fps / scene.render.fps_base,
             'aspect': [scene.render.resolution_x, scene.render.resolution_y],
             'tracks': tracks, 'geometryHash': geometry_digest(scene), 'actionHash': action_digest(scene)}
    scene.frame_set(original_frame)
    signature = hashlib.sha256(json.dumps(state, sort_keys=True, ensure_ascii=True, separators=(',', ':')).encode()).hexdigest()
    return {'snapshot': state, 'signature': signature}


def cube(scene, name, location, scale, parent=None):
    vertices = [(-.5,-.5,-.5),(.5,-.5,-.5),(.5,.5,-.5),(-.5,.5,-.5),
                (-.5,-.5,.5),(.5,-.5,.5),(.5,.5,.5),(-.5,.5,.5)]
    faces = [(0,3,2,1),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]
    mesh = bpy.data.meshes.new(name + '_mesh')
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    obj.parent = parent
    obj.location = location
    obj.scale = scale
    return obj


def make_actor(scene, prefix, location):
    actor = bpy.data.objects.new(prefix + '_actor', None)
    scene.collection.objects.link(actor)
    actor.location = location
    actor['tunseng_role'] = 'actor'
    cube(scene, prefix + '_body', (0, 0, 1.15), (.48, .25, .72), actor)
    cube(scene, prefix + '_head', (0, 0, 1.72), (.29, .25, .31), actor)
    cube(scene, prefix + '_left_leg', (-.13, 0, .37), (.18, .2, .75), actor)
    cube(scene, prefix + '_right_leg', (.13, 0, .37), (.18, .2, .75), actor)
    cube(scene, prefix + '_left_arm', (-.33, 0, 1.15), (.16, .2, .72), actor)
    cube(scene, prefix + '_right_arm', (.33, 0, 1.15), (.16, .2, .72), actor)
    return actor


def make_scene(shot_id, aspect):
    scene = bpy.data.scenes.new('白膜_' + shot_id[:8])
    if not bpy.context.window:
        raise RuntimeError('Blender 没有可用的窗口上下文')
    bpy.context.window.scene = scene
    scene['tunseng_shot'] = shot_id
    scene['tunseng_tracks'] = '{}'
    width, height = (int(part) for part in aspect.split(':'))
    scene.render.resolution_x, scene.render.resolution_y = width * 100, height * 100
    scene.render.resolution_percentage = 100
    scene.render.fps, scene.frame_start, scene.frame_end = 24, 1, 121
    scene.render.engine = 'BLENDER_WORKBENCH'
    prefix = 'WB_' + shot_id[:8]
    cube(scene, prefix + '_ground', (0, 0, -.1), (10, 10, .2))
    cube(scene, prefix + '_wall', (0, 3.5, 1), (10, .2, 2))
    cube(scene, prefix + '_wall_left', (-5, 0, 1), (.2, 7, 2))
    prop = cube(scene, prefix + '_prop', (1.2, .3, .45), (.9, .9, .9))
    prop['tunseng_role'] = 'prop'
    make_actor(scene, prefix, (-.65, 0, 0))
    camera = bpy.data.objects.new(prefix + '_camera', bpy.data.cameras.new(prefix + '_camera_data'))
    scene.collection.objects.link(camera)
    camera['tunseng_role'] = 'camera'
    camera.location = (0, -7, 2.65)
    camera.rotation_euler = (Vector((-.4, 0, 1.05)) - camera.location).to_track_quat('-Z', 'Y').to_euler()
    camera.data.lens = 35
    scene.camera = camera
    scene.frame_set(scene.frame_start)
    return scene


def load_scene(path, shot_id):
    target = os.path.normcase(os.path.normpath(path))
    current = os.path.normcase(os.path.normpath(bpy.data.filepath)) if bpy.data.filepath else ''
    if current != target:
        if bpy.data.filepath and bpy.data.is_dirty:
            raise RuntimeError('Blender 中有未保存的改动，请先保存或解决冲突')
        bpy.ops.wm.open_mainfile(filepath=path, load_ui=False)
    scene = bpy.context.scene
    if scene.get('tunseng_shot') != shot_id:
        matches = [item for item in bpy.data.scenes if item.get('tunseng_shot') == shot_id]
        if len(matches) != 1 or not bpy.context.window:
            raise RuntimeError('白膜文件与镜头不匹配')
        bpy.context.window.scene = matches[0]
        scene = matches[0]
    return scene


def save_and_export(scene, blend_path, glb_path):
    if os.path.exists(blend_path) or os.path.exists(glb_path):
        raise RuntimeError('版本文件已存在，未覆盖')
    os.makedirs(os.path.dirname(blend_path), exist_ok=True)
    scene.frame_set(scene.frame_start)
    # Opening a .blend from an MCP timer clears the current window until the next event.
    window = bpy.context.window or next(iter(bpy.context.window_manager.windows))
    with bpy.context.temp_override(window=window):
        bpy.ops.wm.save_as_mainfile(filepath=blend_path, check_existing=False, compress=False)
        bpy.ops.export_scene.gltf(filepath=glb_path, export_format='GLB', use_active_scene=True,
                                  export_cameras=True, export_animations=True, export_extras=True)
    if not os.path.isfile(blend_path) or not os.path.isfile(glb_path):
        raise RuntimeError('白膜保存或导出失败')


def apply_transform(obj, transform):
    obj.location = transform['position']
    q = transform['quaternion']
    obj.rotation_mode = 'QUATERNION'
    obj.rotation_quaternion = Quaternion((q[3], q[0], q[1], q[2]))
    obj.scale = transform['scale']
    if obj.type == 'CAMERA' and 'lens' in transform:
        obj.data.lens = transform['lens']


def set_tracks(scene, tracks):
    allowed = {obj.name: obj for obj in scene.objects if obj.get('tunseng_role') in ('camera', 'actor', 'prop')}
    previous = json.loads(scene.get('tunseng_tracks', '{}'))
    for name in set(previous) | set(tracks):
        if name not in allowed:
            raise RuntimeError('轨迹对象不在当前白膜')
        obj = allowed[name]
        obj.animation_data_clear()
        frames = tracks.get(name, [])
        if obj.type == 'CAMERA' and any('lens' in key['transform'] for key in frames + previous.get(name, [])):
            for curve in action_curves(obj.data):
                if curve.data_path == 'lens':
                    curve.keyframe_points.clear()
        for key in frames:
            apply_transform(obj, key['transform'])
            for field in ('location', 'rotation_quaternion', 'scale'):
                obj.keyframe_insert(data_path=field, frame=key['frame'])
            if obj.type == 'CAMERA' and 'lens' in key['transform']:
                obj.data.keyframe_insert(data_path='lens', frame=key['frame'])
        if obj.animation_data and obj.animation_data.action:
            action = obj.animation_data.action
            curves = list(action.fcurves) if hasattr(action, 'fcurves') else []
            if not curves and hasattr(action, 'layers'):
                for layer in action.layers:
                    for strip in layer.strips:
                        bag = strip.channelbag(obj.animation_data.action_slot)
                        if bag:
                            curves.extend(bag.fcurves)
            modes = {key['frame']: {'linear': 'LINEAR', 'smooth': 'BEZIER', 'hold': 'CONSTANT'}[key['interpolation']] for key in frames}
            for curve in curves:
                for point in curve.keyframe_points:
                    point.interpolation = modes.get(round(point.co.x), 'BEZIER')
            if obj.type == 'CAMERA':
                for curve in action_curves(obj.data):
                    if curve.data_path == 'lens':
                        for point in curve.keyframe_points:
                            point.interpolation = modes.get(round(point.co.x), 'BEZIER')
    scene['tunseng_tracks'] = json.dumps(tracks, ensure_ascii=False, sort_keys=True)
    scene.frame_end = max(scene.frame_end, max((key['frame'] for keys in tracks.values() for key in keys), default=scene.frame_start))
    scene.frame_set(scene.frame_start)


def sequence_range(scene, path, allow_no_motion=False):
    if not scene.camera:
        raise RuntimeError('白膜缺少相机')
    keys = {round(point.co.x) for target in (scene.camera, scene.camera.data) for curve in action_curves(target) for point in curve.keyframe_points}
    if path:
        start = path['startFrame']
        end = start + math.floor(path['durationSeconds'] * scene.render.fps / scene.render.fps_base + 0.5)
    elif keys:
        start, end = min(keys), max(keys)
    elif allow_no_motion:
        return None
    else:
        raise RuntimeError('请先保存相机轨道或关键帧')
    if start < 1 or end > 100000 or end - start < 2:
        raise RuntimeError('相机轨道的起止时间须覆盖至少三个有效帧')
    return start, end, keys


def window_groups(scene):
    candidates = {obj for obj in scene.objects if obj.get('tunseng_role') == 'window' or
                  any(token in obj.name.casefold() for token in ('window', '窗', 'lattice'))}
    groups = {}
    for obj in sorted(candidates, key=lambda item: item.name):
        parent = obj.parent
        while parent and parent not in candidates:
            parent = parent.parent
        if parent:
            continue
        name = re.sub(r'(?<=lattice)_[vh]\d+(?:\.\d+)?$', '', obj.name, flags=re.IGNORECASE)
        groups.setdefault(name, []).append(obj)
    return groups


def render_sequence_png(scene, output, name):
    path = os.path.join(output, name + '.png')
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True, scene=scene.name)
    if not os.path.isfile(path):
        raise RuntimeError('白膜参考图没有生成')


def keyframe_slots(start, end, count=3):
    if type(count) is not int or not 3 <= count <= 9:
        raise ValueError('关键帧数量须为 3–9 的整数')
    if end - start + 1 < count:
        raise ValueError('相机时间范围不足以容纳这些关键帧')
    frames = [start + math.floor(i * (end - start) / (count - 1) + 0.5) for i in range(count)]
    return {frame: 'first' if i == 0 else 'last' if i == count - 1 else 'middle' if count == 3 else 'key' + str(i)
            for i, frame in enumerate(frames)}


def capture_sequence(scene, output, path, allow_no_motion=False, keyframe_count=3):
    if not bpy.app.background:
        raise RuntimeError('三帧参考须在独立 Blender 进程导出')
    saved_range = sequence_range(scene, path, allow_no_motion)
    if saved_range is None:
        return {'noMotion': True}
    start, end, keys = saved_range
    slots = keyframe_slots(start, end, keyframe_count)
    fps = scene.render.fps / scene.render.fps_base
    meters = scene.unit_settings.scale_length
    steps = min(240, end - start)
    samples = sorted(set(slots) | {round(start + i * (end - start) / steps) for i in range(steps + 1)} |
                     {frame for frame in keys if start <= frame <= end})
    actors = sorted((obj for obj in scene.objects if obj.get('tunseng_role') == 'actor'), key=lambda item: item.name)
    props = sorted((obj for obj in scene.objects if obj.get('tunseng_role') == 'prop'), key=lambda item: item.name)
    windows = window_groups(scene)
    meshes = [obj for obj in scene.objects if obj.type == 'MESH' and not obj.hide_render]
    scene.render.image_settings.file_format = 'PNG'
    scene.render.use_sequencer = False
    scene.render.use_compositing = False
    scene.render.use_border = False
    frames, bounds = [], []
    previous_position = previous_rotation = None
    distance = rotation = 0.0
    for frame in samples:
        scene.frame_set(frame)
        graph = bpy.context.evaluated_depsgraph_get()
        evaluated = scene.camera.evaluated_get(graph)
        matrix = evaluated.matrix_world.copy()
        position, orientation = matrix.translation, matrix.to_quaternion()
        if previous_position is not None:
            distance += (position - previous_position).length
            change = previous_rotation.conjugated() @ orientation
            rotation += 2 * math.atan2(math.hypot(change.x, change.y, change.z), abs(change.w))
        previous_position, previous_rotation = position, orientation
        if frame not in slots:
            continue
        slot = slots[frame]
        forward = orientation @ Vector((0, 0, -1))
        horizontal = math.hypot(forward.x, forward.y)
        camera = {'name': scene.camera.name, 'position': rounded(position), 'forward': rounded(forward),
                  'lensMm': round(evaluated.data.lens, 5), 'heightMeters': round(position.z * meters, 7),
                  'headingDegrees': round(math.degrees(math.atan2(forward.y, forward.x)) % 360, 5) if horizontal > 1e-6 else None,
                  'pitchDegrees': round(math.degrees(math.atan2(forward.z, horizontal)), 5)}
        actor_positions = [{'name': obj.name, 'position': rounded(obj.evaluated_get(graph).matrix_world.translation)} for obj in actors]
        prop_positions = [{'name': obj.name, 'position': rounded(obj.evaluated_get(graph).matrix_world.translation)} for obj in props]
        window_positions = []
        for name, objects in windows.items():
            center = sum((obj.evaluated_get(graph).matrix_world.translation for obj in objects), Vector((0, 0, 0))) / len(objects)
            window_positions.append({'name': name, 'position': rounded(center)})
        frames.append({'slot': slot, 'frame': frame, 'camera': camera, 'actors': actor_positions, 'props': prop_positions, 'windows': window_positions})
        bounds.extend(marker['position'] for marker in [camera, *actor_positions, *prop_positions, *window_positions])
        for obj in meshes:
            mesh = obj.evaluated_get(graph)
            bounds.extend(mesh.matrix_world @ Vector(corner) for corner in mesh.bound_box)
        render_sequence_png(scene, output, slot + '-camera')

    low = [min(point[axis] for point in bounds) for axis in range(3)]
    high = [max(point[axis] for point in bounds) for axis in range(3)]
    center = [(low[axis] + high[axis]) / 2 for axis in range(2)]
    span = max(1, high[0] - low[0], high[1] - low[1]) * 1.28
    overhead = bpy.data.objects.new('Temporary overhead camera', bpy.data.cameras.new('Temporary overhead lens'))
    scene.collection.objects.link(overhead)
    overhead.location = (*center, high[2] + span)
    overhead.data.type = 'ORTHO'
    overhead.data.ortho_scale = span
    overhead.data.clip_end = max(1000, high[2] - low[2] + span * 2)
    scene.render.engine = 'BLENDER_WORKBENCH'
    shading = scene.display.shading
    shading.show_object_outline = True
    shading.show_cavity = True
    shading.cavity_type = 'BOTH'
    scene.render.resolution_x = scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1
    for frame in frames:
        scene.frame_set(frame['frame'])
        scene.camera = overhead
        render_sequence_png(scene, output, frame['slot'] + '-top')

    moving, turning = distance * meters > 1e-5, rotation > 1e-5
    movement = 'translation-and-rotation' if moving and turning else 'translation' if moving else 'rotation' if turning else 'static'
    return {'frames': frames, 'topBounds': {'center': center, 'span': span},
            'motion': {'startFrame': start, 'endFrame': end, 'fps': fps, 'durationSeconds': (end - start) / fps,
                       'coordinateSystem': 'blender-world-z-up', 'unitScale': round(meters, 7),
                       'distanceMeters': round(distance * meters, 7),
                       'rotationDegrees': round(math.degrees(rotation), 5), 'movement': movement}}


def capture_control(scene, output, path, width, height):
    if not bpy.app.background:
        raise RuntimeError('深度运镜须在独立 Blender 进程导出')
    start, end, _ = sequence_range(scene, path)
    fps = scene.render.fps / scene.render.fps_base
    duration = (end - start) / fps
    if duration > 15:
        raise RuntimeError('H3 深度运镜请分成15秒以内的镜头')
    if type(width) is not int or type(height) is not int or min(width, height) < 32 or max(width, height) > 2048:
        raise ValueError('深度运镜分辨率无效')
    active = math.ceil(duration * 24 - 1e-7) + 1
    count = max(5, math.ceil((active - 5) / 17) * 17 + 5)
    scene.render.resolution_x, scene.render.resolution_y = width, height
    scene.render.resolution_percentage = 100
    scene.render.use_sequencer = False
    scene.render.use_border = False
    meshes = [obj for obj in scene.objects if obj.type == 'MESH' and not obj.hide_render]
    poses, far = [], 1.0
    for index in range(count):
        source = min(end, start + index * fps / 24)
        whole = math.floor(source)
        scene.frame_set(whole, subframe=source - whole)
        graph = bpy.context.evaluated_depsgraph_get()
        camera = scene.camera.evaluated_get(graph)
        matrix = camera.matrix_world.copy()
        for obj in meshes:
            evaluated = obj.evaluated_get(graph)
            far = max(far, *((evaluated.matrix_world @ Vector(corner) - matrix.translation).length for corner in evaluated.bound_box))
        projection = camera.calc_matrix_camera(graph, x=width, y=height,
                                              scale_x=scene.render.pixel_aspect_x, scale_y=scene.render.pixel_aspect_y)
        poses.append({'index': index, 'seconds': index / 24, 'sourceFrame': source,
                      'worldMatrix': [rounded(row) for row in matrix], 'projectionMatrix': [rounded(row) for row in projection],
                      'lensMm': float(camera.data.lens), 'sensorWidthMm': float(camera.data.sensor_width),
                      'sensorHeightMm': float(camera.data.sensor_height), 'shift': [camera.data.shift_x, camera.data.shift_y]})
    far *= 1.05
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.cycles.use_animated_seed = False
    scene.view_layers[0].use_pass_z = True
    if hasattr(scene, 'compositing_node_group'):
        tree = bpy.data.node_groups.new('Tunseng depth output', 'CompositorNodeTree')
        scene.compositing_node_group = tree
        tree.interface.new_socket(name='Image', in_out='OUTPUT', socket_type='NodeSocketColor')
        result = tree.nodes.new('NodeGroupOutput')
    else:
        scene.use_nodes = True
        tree = scene.node_tree
        tree.nodes.clear()
        result = tree.nodes.new('CompositorNodeComposite')
    layers = tree.nodes.new('CompositorNodeRLayers')
    try:
        normalise = tree.nodes.new('ShaderNodeMapRange')
        normalise.clamp = True
    except RuntimeError:
        normalise = tree.nodes.new('CompositorNodeMapRange')
        normalise.use_clamp = True
    for socket, value in zip(list(normalise.inputs)[1:5], (0.0, far, 1.0, 0.0)):
        socket.default_value = value
    tree.links.new(layers.outputs['Depth'], normalise.inputs[0])
    tree.links.new(normalise.outputs[0], result.inputs[0])
    scene.render.use_compositing = True
    scene.view_settings.view_transform = 'Raw'
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.color_depth = '8'
    os.makedirs(output, exist_ok=True)
    for pose in poses[:active]:
        source = pose['sourceFrame']
        scene.frame_set(math.floor(source), subframe=source - math.floor(source))
        scene.render.filepath = os.path.join(output, f"depth-{pose['index']:05d}.png")
        bpy.ops.render.render(write_still=True, scene=scene.name)
    # H3 requires 17n+5 frames. Hold the endpoint instead of changing camera speed.
    import shutil
    for index in range(active, count):
        shutil.copyfile(os.path.join(output, f'depth-{active-1:05d}.png'), os.path.join(output, f'depth-{index:05d}.png'))
    answer = {'motion': {'startFrame': start, 'endFrame': end, 'fps': fps}, 'width': width, 'height': height,
              'frameCount': count, 'activeFrames': active, 'paddingFrames': count - active,
              'outputFps': 24, 'durationSeconds': duration, 'depthRangeMeters': [0.0, far * scene.unit_settings.scale_length],
              'coordinateSystem': 'blender-world-z-up', 'unitScale': scene.unit_settings.scale_length, 'poses': poses}
    with open(os.path.join(output, 'camera-poses.json'), 'w', encoding='utf8') as file:
        json.dump(answer, file, ensure_ascii=False)
    return answer


action = payload['action']
if action == 'create':
    current_scene = make_scene(payload['shotId'], payload['aspect'])
    save_and_export(current_scene, payload['outputBlend'], payload['outputGlb'])
    answer = describe(current_scene)
elif action in ('snapshot', 'transform', 'tracks', 'frame', 'adopt', 'capture', 'captureSequence', 'captureControl', 'add', 'aspect'):
    current_scene = load_scene(payload['blendPath'], payload['shotId'])
    before = describe(current_scene)
    if action in ('transform', 'tracks', 'capture', 'captureSequence', 'captureControl', 'add', 'aspect') and before['signature'] != payload['expectedSignature']:
        raise RuntimeError('Blender 场景已在工作台外更改，请刷新后再操作')
    if action == 'transform':
        obj = current_scene.objects.get(payload['objectName'])
        if not obj or obj.get('tunseng_role') not in ('camera', 'actor', 'prop'):
            raise RuntimeError('请选择当前白膜中的相机、人物或道具')
        apply_transform(obj, payload['transform'])
        save_and_export(current_scene, payload['outputBlend'], payload['outputGlb'])
    elif action == 'tracks':
        set_tracks(current_scene, payload['tracks'])
        save_and_export(current_scene, payload['outputBlend'], payload['outputGlb'])
    elif action == 'aspect':
        width, height = (int(part) for part in payload['aspect'].split(':'))
        current_scene.render.resolution_x, current_scene.render.resolution_y = width * 100, height * 100
        save_and_export(current_scene, payload['outputBlend'], payload['outputGlb'])
    elif action == 'adopt':
        save_and_export(current_scene, payload['outputBlend'], payload['outputGlb'])
    elif action == 'add':
        prefix = 'WB_' + payload['shotId'][:8] + '_' + payload['objectToken']
        if payload['role'] == 'actor':
            make_actor(current_scene, prefix, (.8, 0, 0))
        elif payload['role'] == 'prop':
            obj = cube(current_scene, prefix + '_prop', (0, 1, .45), (.9, .9, .9))
            obj['tunseng_role'] = 'prop'
        else:
            raise RuntimeError('不支持的白膜对象')
        save_and_export(current_scene, payload['outputBlend'], payload['outputGlb'])
    elif action == 'capture':
        output = payload['outputImage']
        if os.path.exists(output):
            raise RuntimeError('白膜参考图已存在，未覆盖')
        os.makedirs(os.path.dirname(output), exist_ok=True)
        old_frame = current_scene.frame_current
        old_path = current_scene.render.filepath
        old_format = current_scene.render.image_settings.file_format
        hidden = []
        try:
            current_scene.frame_set(payload['frame'])
            if not payload['showActors']:
                for obj in current_scene.objects:
                    if obj.get('tunseng_role') == 'actor':
                        for part in [obj] + list(obj.children_recursive):
                            hidden.append((part, part.hide_render))
                            part.hide_render = True
            current_scene.render.filepath = output
            current_scene.render.image_settings.file_format = 'PNG'
            bpy.ops.render.render(write_still=True, scene=current_scene.name)
            if not os.path.isfile(output):
                raise RuntimeError('白膜参考图没有生成')
        finally:
            for part, value in hidden:
                part.hide_render = value
            current_scene.render.filepath = old_path
            current_scene.render.image_settings.file_format = old_format
            current_scene.frame_set(old_frame)
    if action == 'frame':
        old_frame = current_scene.frame_current
        current_scene.frame_set(payload['frame'])
        answer = {'frame': payload['frame'], 'objects': controls_at_current_frame(current_scene)}
        current_scene.frame_set(old_frame)
    elif action == 'capture':
        answer = {'outputImage': payload['outputImage'], 'frame': payload['frame'], 'showActors': payload['showActors']}
    elif action == 'captureSequence':
        answer = capture_sequence(current_scene, payload['output'], payload['cameraPath'], payload.get('allowNoMotion', False), payload.get('keyframeCount', 3))
    elif action == 'captureControl':
        answer = capture_control(current_scene, payload['output'], payload['cameraPath'], payload['width'], payload['height'])
    else:
        answer = describe(current_scene)
else:
    raise RuntimeError('不支持的白膜操作')

print('TUNSENG_JSON=' + json.dumps(answer, ensure_ascii=True, separators=(',', ':')))
