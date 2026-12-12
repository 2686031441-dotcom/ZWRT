from pathlib import Path
import sys
s=Path(sys.argv[1]).read_text()
required=('SR1010_ABI13_COMPLETE_READ_CHALLENGE id=1 file=11 prism=12',
          'SR1010_ABI13_ACTUAL_PRISM_TUN_JOIN_EXACT_ONCE id=1 digest=d04e3b453dfcae8a4e8ed27b12043021efc7434336ace0c36d0a39d5630f38f3',
          'SR1010_JOINT_SOCKS_EXACT_STUN_NONCE_52000011',
          'SR1010_JOINT_INDEPENDENT_CLIENT_REAL_REPLY_52000011',
          'SR1010_RECEIPT_LAB_EXIT=0','Power down')
for marker in required:
 assert s.count(marker)==1,(marker,s.count(marker))
for bad in ('Kernel panic','Unable to handle kernel','Oops:',
            'SR1010_ABI13_CHALLENGE_FAILED','SR1010_ABI13_JOIN_FAILED','NOT_REFUSED'):
 assert bad not in s,bad
assert s.index(required[0])<s.index(required[1])
assert 'counter packets 1 bytes 48 meta mark set 0x00000162' in s
print('SR1010_ABI13_ACTUAL_PRISM_AND_EXACT_TUN_JOIN_WITH_INDEPENDENT_REPLY')
