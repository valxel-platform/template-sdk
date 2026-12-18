"""Generates src/example_sdk/models.py from ../api/openapi.yaml on every build, so it never drifts."""

from pathlib import Path
from typing import Any

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class GenerateModels(BuildHookInterface):  # type: ignore[type-arg]
    def initialize(self, version: str, build_data: dict[str, Any]) -> None:
        from datamodel_code_generator import DataModelType, InputFileType, generate

        root = Path(self.root)
        spec = root / "api" / "openapi.yaml"  # in an sdist
        if not spec.exists():
            spec = root.parent / "api" / "openapi.yaml"  # in the repository
        generate(
            spec,
            input_file_type=InputFileType.OpenAPI,
            output=root / "src" / "example_sdk" / "models.py",
            output_model_type=DataModelType.PydanticV2BaseModel,
            disable_timestamp=True,
        )
