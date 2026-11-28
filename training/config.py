"""Second-attempt recipe. The first run is archived under training/attempts/attempt1.

That run used rank 16 on every attention and MLP projection, learning rate 2e-4,
then a second epoch at 5e-5, and it truncated most rows at 768 tokens. The
adapter repeated itself and lost facts. This recipe keeps the MLP frozen, uses
a smaller attention LoRA, one epoch, and only chats that still contain the
stop token.
"""

BASE_MODEL = "Qwen/Qwen2.5-0.5B-Instruct"
DATASET_ID = "HuggingFaceTB/smol-smoltalk"
DATASET_SPLIT = "train"
MAX_GENERAL = 3_000
PERSONA_REPEAT = 2
MAX_ASSISTANT_CHARS = 400
MAX_SEQ = 768
LORA_R = 8
LORA_ALPHA = 16
LORA_DROPOUT = 0.05
LEARNING_RATE = 5e-5
EPOCHS = 1
BATCH = 4
GRAD_ACCUM = 4
SEED = 22
# Attention only. The MLP is where most factual recall sits; the first run
# updated it and the knowledge score fell from 0.917 to 0.750.
TARGET_MODULES = [
    "q_proj",
    "k_proj",
    "v_proj",
    "o_proj",
]
