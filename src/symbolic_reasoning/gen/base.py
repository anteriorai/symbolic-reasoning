from pydantic import BaseModel, SerializerFunctionWrapHandler, model_serializer


class OptionalShortCircuitModel(BaseModel):
    """Keep the original JSON shape for expressions without a short_circuit setting."""

    @model_serializer(mode="wrap")
    def serialize(self, handler: SerializerFunctionWrapHandler) -> dict[str, object]:
        fields: dict[str, object] = handler(self)
        if fields.get("short_circuit") is None:
            fields.pop("short_circuit", None)
        return fields
