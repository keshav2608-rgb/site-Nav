"""Context assembly entrypoint."""


async def build(user_id: str, instruction: str, use_memory: bool) -> dict:
    return {"documents": [], "memories": [], "history": []}
