import os
import bpy
import addon_utils

addon_utils.enable('blender_mcp', default_set=False, persistent=True)
bpy.context.scene.blendermcp_port = int(os.environ.get('TUNSENG_BLENDER_PORT', '9876'))
bpy.context.scene.blendermcp_auto_start_server = True
print('Tunseng workbench Blender is starting on loopback only.')
