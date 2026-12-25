"""Bounded local block-map proof; no remote requests or installer execution."""
import base64, gzip, hashlib, io, json, os, re, stat, sys
MAX_MAP=16*1024*1024
MAX_INSTALLER=2*1024*1024*1024
MAX_BLOCKS=500000

def pairs(entries):
    result={}
    for k,v in entries:
        if k in result: raise ValueError('Duplicate JSON key')
        result[k]=v
    return result

def ordinary_file(path, limit):
    st=os.lstat(path)
    if not stat.S_ISREG(st.st_mode) or st.st_size<=0 or st.st_size>limit or getattr(st,'st_file_attributes',0)&0x400:raise ValueError('Invalid fixture file')
    return st.st_size

def verify(installer, mapping):
    length=ordinary_file(installer,MAX_INSTALLER);ordinary_file(mapping,MAX_MAP)
    with gzip.open(mapping,'rb') as stream:
        payload=stream.read(MAX_MAP+1)
    if len(payload)>MAX_MAP:raise ValueError('Excessive blockmap expansion')
    document=json.loads(payload.decode('utf-8','strict'),object_pairs_hook=pairs,parse_constant=lambda _:(_ for _ in ()).throw(ValueError('Nonfinite')))
    if type(document)!=dict or set(document)!={'version','files'} or document['version']!='2' or type(document['files'])!=list or len(document['files'])!=1:raise ValueError('Unsupported map')
    f=document['files'][0]
    if type(f)!=dict or set(f)!={'name','offset','sizes','checksums'} or f['name']!='file' or type(f['offset'])!=int or f['offset']!=0:raise ValueError('Unsupported map file')
    sizes,checks=f['sizes'],f['checksums']
    if type(sizes)!=list or type(checks)!=list or not 1<=len(sizes)==len(checks)<=MAX_BLOCKS:raise ValueError('Invalid count')
    if any(type(s)!=int or not 0<s<=16*1024*1024 for s in sizes) or sum(sizes)!=length:raise ValueError('Incomplete coverage')
    with open(installer,'rb') as stream:
        for size,expected in zip(sizes,checks):
            if type(expected)!=str or not re.fullmatch(r'[A-Za-z0-9+/]{24}',expected):raise ValueError('Invalid digest encoding')
            block=stream.read(size)
            if len(block)!=size or base64.b64encode(hashlib.blake2b(block,digest_size=18).digest()).decode('ascii')!=expected:raise ValueError('Block digest mismatch')
        if stream.read(1):raise ValueError('Trailing data')
    return len(sizes)

if __name__=='__main__':
    if len(sys.argv)!=3:sys.exit(2)
    try:print(verify(sys.argv[1],sys.argv[2]))
    except (ValueError,OSError,TypeError,UnicodeError,EOFError):sys.exit(1)
