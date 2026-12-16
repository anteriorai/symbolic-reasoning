from pydantic import BaseModel, SerializerFunctionWrapHandler, model_serializer


class OptionalCoverageModel(BaseModel):
    """Keep the original JSON shape for expressions without a coverage override."""

    @model_serializer(mode="wrap")
    def serialize(self, handler: SerializerFunctionWrapHandler) -> dict[str, object]:
        fields: dict[str, object] = handler(self)
        if fields.get("coverage") is None:
            fields.pop("coverage", None)
        return fields
