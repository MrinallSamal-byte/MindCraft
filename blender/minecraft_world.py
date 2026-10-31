"""The world moved to blender/mc/. This file runs the same entry point, so old commands still work."""
import os
import runpy

runpy.run_path(os.path.join(os.path.dirname(os.path.abspath(__file__)), "mc", "run.py"), run_name="__main__")
