# AutoRE's adapters contain only Q and V projections. Match llama.cpp b6500's
# LlamaModel permutation and convert_lora_to_gguf.py lora_a/lora_b convention.
import argparse
import hashlib
import json
import re
from pathlib import Path
import numpy as np
from safetensors.numpy import load_file
import gguf

parser = argparse.ArgumentParser(
    description="Convert the three pinned AutoRE Mistral adapters to F16 GGUF."
)
parser.add_argument("runtime", type=Path)
root = parser.parse_args().runtime
checks = {
    "relation": "18f97c5f9ce1818307e7f57f22935bfbd0b614da0fd8551fd2ed7bb61b7bc4e9",
    "subject": "e69b0b01a0dde0818915e1322c41b27d9af54bdf096309a2e597a30820d0b6ae",
    "fact": "1702dbbb830177dc1a8294b9a41809ba124013da167903e9d5e86d3dc32da891",
}
for stage, expected in checks.items():
    folder = root / "pinned-adapters" / stage
    path = folder / "adapter_model.safetensors"
    assert hashlib.sha256(path.read_bytes()).hexdigest() == expected
    config = json.loads((folder / "adapter_config.json").read_text())
    assert (
        config["r"] == 100
        and config["lora_alpha"] == 16
        and set(config["target_modules"]) == {"q_proj", "v_proj"}
    )
    tensors = load_file(path)
    assert len(tensors) == 128
    out = root / (stage + ".gguf")
    writer = gguf.GGUFWriter(out, "llama")
    writer.add_type(gguf.GGUFType.ADAPTER)
    writer.add_string(gguf.Keys.Adapter.TYPE, "lora")
    writer.add_float32(gguf.Keys.Adapter.LORA_ALPHA, config["lora_alpha"])
    for name, data in tensors.items():
        layer, proj, part = re.fullmatch(
            r"base_model\.model\.model\.layers\.(\d+)\.self_attn\.([qv])_proj\.lora_([AB])\.weight",
            name,
        ).groups()
        if proj == "q" and part == "B":
            data = data.reshape(32, 2, 64, 100).swapaxes(1, 2).reshape(4096, 100)
        writer.add_tensor(
            f"blk.{layer}.attn_{proj}.weight.lora_{part.lower()}",
            np.ascontiguousarray(data, dtype=np.float16),
        )
    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_tensors_to_file()
    writer.close()
    print(stage, hashlib.sha256(out.read_bytes()).hexdigest())
