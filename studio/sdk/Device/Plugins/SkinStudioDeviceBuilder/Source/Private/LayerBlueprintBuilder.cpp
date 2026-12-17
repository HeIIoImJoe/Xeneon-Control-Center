// Editor-only graph generation. Generated assets reference Engine and SkinApi,
// never this builder module. All per-frame and key-event work is Blueprint VM code.
#include "SkinStudioDeviceBuilder.h"
#include "SkinCreatorLibrary.h"
#include "KeyEventReceiver.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialParameterCollection.h"
#include "Components/StaticMeshComponent.h"
#include "Components/TextRenderComponent.h"
#include "Components/SceneComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/Font.h"
#include "Engine/SimpleConstructionScript.h"
#include "Engine/SCS_Node.h"
#include "Engine/Blueprint.h"
#include "Engine/BlueprintGeneratedClass.h"
#include "GameFramework/Actor.h"
#include "Kismet/GameplayStatics.h"
#include "Kismet/KismetMathLibrary.h"
#include "Kismet/KismetMaterialLibrary.h"
#include "Kismet/KismetRenderingLibrary.h"
#include "Kismet/KismetStringLibrary.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Engine/TextureRenderTarget2D.h"
#include "Kismet/KismetArrayLibrary.h"
#include "Kismet/KismetSystemLibrary.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "EdGraphSchema_K2.h"
#include "K2Node_Event.h"
#include "K2Node_CustomEvent.h"
#include "K2Node_CallFunction.h"
#include "K2Node_CallArrayFunction.h"
#include "K2Node_GetArrayItem.h"
#include "K2Node_AddDelegate.h"
#include "K2Node_IfThenElse.h"
#include "K2Node_ExecutionSequence.h"
#include "K2Node_VariableGet.h"
#include "K2Node_VariableSet.h"
#include "AssetRegistryModule.h"
#include "UObject/UnrealType.h"

namespace StudioLayerBuilder
{
struct V
{
 UEdGraphPin* Pin=nullptr; FString Literal;
 V(){} V(UEdGraphPin* P):Pin(P){} V(float N):Literal(FString::SanitizeFloat(N)){} V(const FString& S):Literal(S){}
};
struct Graph
{
 UBlueprint* BP; UEdGraph* G; bool Good=true; int32 Count=0;
 Graph(UBlueprint* In):BP(In),G(In->UbergraphPages[0]){}
 template<class T>T* Node(){auto* N=NewObject<T>(G);G->AddNode(N,false,false);N->CreateNewGuid();N->NodePosX=(Count%12)*270;N->NodePosY=(Count/12)*270;Count++;return N;}
 UEdGraphPin* Pin(UEdGraphNode* N,const TCHAR* Name){auto* P=N?N->FindPin(Name):nullptr;if(!P){Good=false;UE_LOG(LogTemp,Error,TEXT("Native layer graph is missing pin %s"),Name);}return P;}
 void Connect(UEdGraphPin* A,UEdGraphPin* B){if(!A||!B||!GetDefault<UEdGraphSchema_K2>()->TryCreateConnection(A,B)){Good=false;UE_LOG(LogTemp,Error,TEXT("Native layer graph connection failed: %s -> %s"),A?*A->PinName.ToString():TEXT("null"),B?*B->PinName.ToString():TEXT("null"));}}
 void Input(UEdGraphNode* N,const TCHAR* Name,V Value){auto* P=Pin(N,Name);if(!P)return;if(Value.Pin)Connect(Value.Pin,P);else GetDefault<UEdGraphSchema_K2>()->TrySetDefaultValue(*P,Value.Literal);}
 UK2Node_CallFunction* Call(UClass* Class,const TCHAR* Name){UFunction* F=Class->FindFunctionByName(Name);if(!F){Good=false;UE_LOG(LogTemp,Error,TEXT("Native layer function unavailable: %s"),Name);return nullptr;}auto* N=Node<UK2Node_CallFunction>();N->SetFromFunction(F);N->AllocateDefaultPins();return N;}
 V Math(const TCHAR* Name,V A,V B){auto* N=Call(UKismetMathLibrary::StaticClass(),Name);Input(N,TEXT("A"),A);Input(N,TEXT("B"),B);return Pin(N,TEXT("ReturnValue"));}
 V Unary(const TCHAR* Name,V A,const TCHAR* In=TEXT("A")){auto* N=Call(UKismetMathLibrary::StaticClass(),Name);Input(N,In,A);return Pin(N,TEXT("ReturnValue"));}
 V Clamp(V A,float Low=0,float High=1){auto* N=Call(UKismetMathLibrary::StaticClass(),TEXT("FClamp"));Input(N,TEXT("Value"),A);Input(N,TEXT("Min"),Low);Input(N,TEXT("Max"),High);return Pin(N,TEXT("ReturnValue"));}
 V Vector(V X,V Y,V Z=0.f){auto* N=Call(UKismetMathLibrary::StaticClass(),TEXT("MakeVector"));Input(N,TEXT("X"),X);Input(N,TEXT("Y"),Y);Input(N,TEXT("Z"),Z);return Pin(N,TEXT("ReturnValue"));}
 V Rotator(V Yaw){auto* N=Call(UKismetMathLibrary::StaticClass(),TEXT("MakeRotator"));Input(N,TEXT("Yaw"),Yaw);return Pin(N,TEXT("ReturnValue"));}
 V Time(){return Pin(Call(UGameplayStatics::StaticClass(),TEXT("GetTimeSeconds")),TEXT("ReturnValue"));}
 void Variable(const TCHAR* Name,const FEdGraphPinType& Type,const FString& Default){Good&=FBlueprintEditorUtils::AddMemberVariable(BP,FName(Name),Type,Default);}
 V Get(const TCHAR* Name){auto* N=Node<UK2Node_VariableGet>();N->VariableReference.SetSelfMember(Name);N->AllocateDefaultPins();return Pin(N,Name);}
 UEdGraphPin* Set(const TCHAR* Name,V Value,UEdGraphPin* Exec){auto* N=Node<UK2Node_VariableSet>();N->VariableReference.SetSelfMember(Name);N->AllocateDefaultPins();Input(N,Name,Value);Connect(Exec,Pin(N,TEXT("execute")));return Pin(N,TEXT("then"));}
 UEdGraphPin* Parameter(UMaterialParameterCollection* Collection,const FString& Name,V Value,UEdGraphPin* Exec){auto* N=Call(UKismetMaterialLibrary::StaticClass(),TEXT("SetScalarParameterValue"));if(auto* P=Pin(N,TEXT("Collection")))P->DefaultObject=Collection;Input(N,TEXT("ParameterName"),Name);Input(N,TEXT("ParameterValue"),Value);Connect(Exec,Pin(N,TEXT("execute")));return Pin(N,TEXT("then"));}
 UEdGraphPin* NamedParameter(UMaterialParameterCollection* Collection,V Name,V Value,UEdGraphPin* Exec){auto* N=Call(UKismetMaterialLibrary::StaticClass(),TEXT("SetScalarParameterValue"));Pin(N,TEXT("Collection"))->DefaultObject=Collection;Input(N,TEXT("ParameterName"),Name);Input(N,TEXT("ParameterValue"),Value);Connect(Exec,Pin(N,TEXT("execute")));return Pin(N,TEXT("then"));}
 V ReadParameter(UMaterialParameterCollection* Collection,const FString& Name,UEdGraphPin*& Exec){auto* N=Call(UKismetMaterialLibrary::StaticClass(),TEXT("GetScalarParameterValue"));if(auto* P=Pin(N,TEXT("Collection")))P->DefaultObject=Collection;Input(N,TEXT("ParameterName"),Name);Connect(Exec,Pin(N,TEXT("execute")));Exec=Pin(N,TEXT("then"));return Pin(N,TEXT("ReturnValue"));}
 UK2Node_Event* Event(const TCHAR* Name){auto* N=Node<UK2Node_Event>();N->EventReference.SetExternalMember(Name,AActor::StaticClass());N->bOverrideFunction=true;N->AllocateDefaultPins();return N;}
 UK2Node_IfThenElse* Branch(V Condition,UEdGraphPin* Exec){auto* N=Node<UK2Node_IfThenElse>();N->AllocateDefaultPins();Input(N,TEXT("Condition"),Condition);Connect(Exec,Pin(N,TEXT("execute")));return N;}
};
float Num(const TSharedPtr<FJsonObject>& J,const TCHAR* Field,float Default){double Out;return J.IsValid()&&J->TryGetNumberField(Field,Out)&&FMath::IsFinite(Out)?float(Out):Default;}
FString Str(const TSharedPtr<FJsonObject>& J,const TCHAR* Field,const TCHAR* Default=TEXT("")){FString Out;return J.IsValid()&&J->TryGetStringField(Field,Out)?Out:FString(Default);}
bool Flag(const TSharedPtr<FJsonObject>& J,const TCHAR* Field,bool Default){bool Out;return J.IsValid()&&J->TryGetBoolField(Field,Out)?Out:Default;}
float Rand(uint32 Seed,uint32 Index){uint32 X=Seed^((Index+1)*374761393u);X=(X^(X>>13))*1274126177u;return float(double(X^(X>>16))/4294967296.0);}
V Add(Graph& B,V A,V C){return B.Math(TEXT("Add_FloatFloat"),A,C);} V Sub(Graph& B,V A,V C){return B.Math(TEXT("Subtract_FloatFloat"),A,C);} V Mul(Graph& B,V A,V C){return B.Math(TEXT("Multiply_FloatFloat"),A,C);} V Div(Graph& B,V A,V C){return B.Math(TEXT("Divide_FloatFloat"),A,C);}
V Smooth(Graph& B,V A){V T=B.Clamp(A);return Mul(B,Mul(B,T,T),Sub(B,3.f,Mul(B,2.f,T)));}
V Timeline(Graph& B,const TSharedPtr<FJsonObject>& Layer,const TCHAR* Property,V Clock,float Default)
{
 V Value(Num(Layer,Property,Default));const TArray<TSharedPtr<FJsonValue>>* Frames=nullptr;
 if(!Layer->TryGetArrayField(TEXT("keyframes"),Frames))return Value;
 float PreviousTime=0,PreviousValue=Num(Layer,Property,Default);
 for(const auto& Item:*Frames){auto F=Item->AsObject();if(Str(F,TEXT("property"))!=Property)continue;
  float NextTime=Num(F,TEXT("time"),0),NextValue=Num(F,TEXT("value"),PreviousValue);V Phase=NextTime>PreviousTime?B.Clamp(Div(B,Sub(B,Clock,PreviousTime),NextTime-PreviousTime)):V(1.f);
  FString Easing=Str(F,TEXT("easing"),TEXT("linear"));V Factor=Phase;if(Easing==TEXT("ease-in"))Factor=Mul(B,Phase,Phase);else if(Easing==TEXT("ease-out"))Factor=Sub(B,1.f,Mul(B,Sub(B,1.f,Phase),Sub(B,1.f,Phase)));else if(Easing==TEXT("smooth"))Factor=Smooth(B,Phase);
  Value=Add(B,Value,Mul(B,NextValue-PreviousValue,Factor));PreviousTime=NextTime;PreviousValue=NextValue;
 }return Value;
}

}

#include "GameBlueprintLogic.inl"
#include "PrismBlueprintLogic.inl"
#include "HeatmapBlueprintLogic.inl"

UBlueprint* USkinStudioDeviceBuilder::CreateLayerBlueprint(UMaterialParameterCollection* Collection,UMaterialInterface* Material,const FString& LayerJson,const FString& RulesJson,const FString& AssetName)
{
 using namespace StudioLayerBuilder;
 TSharedPtr<FJsonObject> Layer;TArray<TSharedPtr<FJsonValue>> Rules;
 if(!Collection||LayerJson.Len()>1024*1024||RulesJson.Len()>1024*1024||!AssetName.StartsWith(TEXT("BP_Layer_"))||AssetName.Len()>64)return nullptr;
 for(TCHAR C:AssetName)if(!FChar::IsAlnum(C)&&C!='_')return nullptr;
 if(!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(LayerJson),Layer)||!Layer.IsValid()||!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(RulesJson),Rules)||Rules.Num()>32)return nullptr;
 const FString Path=TEXT("/Game/Companion/")+AssetName;
 if(LoadObject<UObject>(nullptr,*(Path+TEXT(".")+AssetName)))return nullptr;
 UPackage* Package=CreatePackage(*Path);UBlueprint* BP=FKismetEditorUtilities::CreateBlueprint(AActor::StaticClass(),Package,FName(*AssetName),BPTYPE_Normal,UBlueprint::StaticClass(),UBlueprintGeneratedClass::StaticClass());
 if(!BP||BP->UbergraphPages.Num()!=1)return nullptr;
 const float Width=Num(Layer,TEXT("width"),1920),Height=Num(Layer,TEXT("height"),550),X=Num(Layer,TEXT("x"),0)+Width/2-960,Y=Num(Layer,TEXT("y"),0)+Height/2-275,Depth=Num(Layer,TEXT("nativeDepth"),0),Rotation=Num(Layer,TEXT("rotation"),0);
 const bool Text=Str(Layer,TEXT("type"))==TEXT("text")&&!Flag(Layer,TEXT("nativeTextRaster"),false);
 // Keep geometry scale/orientation below an identity root. Actor pulse/motion
 // must not replace the plane's width/height or a text component's facing axis.
 USCS_Node* SceneRoot=BP->SimpleConstructionScript->CreateNode(USceneComponent::StaticClass(),TEXT("SceneRoot"));
 Cast<USceneComponent>(SceneRoot->ComponentTemplate)->SetMobility(EComponentMobility::Movable);
 USCS_Node* RootNode=BP->SimpleConstructionScript->CreateNode(Text?UTextRenderComponent::StaticClass():UStaticMeshComponent::StaticClass(),TEXT("SkinObject"));
 if(Text){auto* C=Cast<UTextRenderComponent>(RootNode->ComponentTemplate);C->SetText(FText::FromString(Str(Layer,TEXT("text"))));C->SetWorldSize(Num(Layer,TEXT("fontSize"),72));C->SetTextRenderColor(FColor::FromHex(Str(Layer,TEXT("color"),TEXT("#ffffff"))));C->SetHorizontalAlignment(Str(Layer,TEXT("textAlign"))==TEXT("left")?EHTA_Left:Str(Layer,TEXT("textAlign"))==TEXT("right")?EHTA_Right:EHTA_Center);C->SetVerticalAlignment(Str(Layer,TEXT("textVertical"))==TEXT("top")?EVRTA_TextTop:Str(Layer,TEXT("textVertical"))==TEXT("bottom")?EVRTA_TextBottom:EVRTA_TextCenter);C->SetRelativeRotation(FRotationMatrix::MakeFromXY(FVector(0,0,1),FVector(-1,0,0)).Rotator());C->SetCollisionEnabled(ECollisionEnabled::NoCollision);}
 else{if(!Material)return nullptr;auto* C=Cast<UStaticMeshComponent>(RootNode->ComponentTemplate);const FString MeshPath=Str(Layer,TEXT("nativeParticleMesh"),TEXT("/Game/Companion/Meshes/Plane.Plane"));if(!MeshPath.StartsWith(TEXT("/Game/Companion/Meshes/")))return nullptr;auto* Mesh=LoadObject<UStaticMesh>(nullptr,*MeshPath);if(!Mesh)return nullptr;C->SetStaticMesh(Mesh);C->SetMaterial(0,Material);C->SetRelativeScale3D(FVector(Width/100,Height/100,1));C->SetCollisionEnabled(ECollisionEnabled::NoCollision);C->SetCastShadow(false);C->SetMobility(EComponentMobility::Movable);}
 if(Text){auto* C=Cast<UTextRenderComponent>(RootNode->ComponentTemplate);auto* Font=LoadObject<UFont>(nullptr,TEXT("/Game/Companion/Fonts/StudioFont.StudioFont"));if(!Font||!Material)return nullptr;C->SetFont(Font);C->SetTextMaterial(Material);C->SetMobility(EComponentMobility::Movable);C->SetRelativeLocation(FVector(Str(Layer,TEXT("textAlign"))==TEXT("left")?-Width/2:Str(Layer,TEXT("textAlign"))==TEXT("right")?Width/2:0,Str(Layer,TEXT("textVertical"))==TEXT("top")?-Height/2:Str(Layer,TEXT("textVertical"))==TEXT("bottom")?Height/2:0,0));}
 // Canvas layers require explicit order: distance-based translucency sorting
 // can otherwise draw a large background over an off-center fish or image.
 Cast<UPrimitiveComponent>(RootNode->ComponentTemplate)->SetTranslucentSortPriority(int32(Depth));
 if(Flag(Layer,TEXT("nativeComposite"),false))Cast<UPrimitiveComponent>(RootNode->ComponentTemplate)->SetVisibility(false);
 SceneRoot->AddChildNode(RootNode);BP->SimpleConstructionScript->AddNode(SceneRoot);
 const bool Surfacing=Flag(Layer,TEXT("koiFeeder"),false)&&!Text;if(Surfacing)FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);
 Graph B(BP);FEdGraphPinType Float;Float.PinCategory=UEdGraphSchema_K2::PC_Float;FEdGraphPinType Bool;Bool.PinCategory=UEdGraphSchema_K2::PC_Boolean;FEdGraphPinType Vector;Vector.PinCategory=UEdGraphSchema_K2::PC_Struct;Vector.PinSubCategoryObject=TBaseStructure<FVector>::Get();
 B.Variable(TEXT("CurrentOffset"),Vector,TEXT("(X=0,Y=0,Z=0)"));B.Variable(TEXT("FleeGoal"),Vector,TEXT("(X=0,Y=0,Z=0)"));B.Variable(TEXT("FleeTime"),Float,TEXT("-1000"));B.Variable(TEXT("FleeDuration"),Float,TEXT("1"));B.Variable(TEXT("SkinVisible"),Bool,Flag(Layer,TEXT("visible"),true)?TEXT("True"):TEXT("False"));
 FEdGraphPinType SchoolType;SchoolType.PinCategory=UEdGraphSchema_K2::PC_Object;SchoolType.PinSubCategoryObject=AActor::StaticClass();SchoolType.ContainerType=EPinContainerType::Array;B.Variable(TEXT("SchoolMembers"),SchoolType,TEXT("()"));B.Variable(TEXT("SchoolReady"),Bool,TEXT("False"));
 B.Variable(TEXT("SwimSpeed"),Float,TEXT("60"));B.Variable(TEXT("SwimSeparation"),Vector,TEXT("(X=0,Y=0,Z=0)"));
 B.Variable(TEXT("FleeYaw"),Float,FString::SanitizeFloat(Rotation));B.Variable(TEXT("LastUpKey"),Float,TEXT("-1"));B.Variable(TEXT("LastUpTime"),Float,TEXT("-10"));B.Variable(TEXT("Bouncing"),Bool,TEXT("False"));B.Variable(TEXT("LastDownKey"),Float,TEXT("-1"));B.Variable(TEXT("LastDownTime"),Float,TEXT("-10"));if(Surfacing){FEdGraphPinType SortType;SortType.PinCategory=UEdGraphSchema_K2::PC_Int;B.Variable(TEXT("SortNow"),SortType,FString::FromInt(int32(Depth)));}B.Variable(TEXT("InputBound"),Bool,TEXT("False"));
 FEdGraphPinType CursorType;CursorType.PinCategory=UEdGraphSchema_K2::PC_Int;for(int32 I=0;I<Rules.Num();I++)B.Variable(*FString::Printf(TEXT("EventCursor%d"),I),CursorType,TEXT("0"));
 FEdGraphPinType HeldType=Bool;HeldType.ContainerType=EPinContainerType::Array;TArray<FString> HeldDefaults;HeldDefaults.Init(TEXT("False"),256);B.Variable(TEXT("HeldCodes"),HeldType,TEXT("(")+FString::Join(HeldDefaults,TEXT(","))+TEXT(")"));
 // Xeneon Control Center: rules with minDepth fire once per press, when the depth the keyboard reports reaches it
 // (often on a later, deeper event of the same press), and are re-armed when the key is let go.
 int32 DeepCount=0;for(int32 I=0;I<Rules.Num();I++)if(Num(Rules[I]->AsObject(),TEXT("minDepth"),0)>0){DeepCount++;B.Variable(*FString::Printf(TEXT("DeepFired%d"),I),HeldType,TEXT("(")+FString::Join(HeldDefaults,TEXT(","))+TEXT(")"));}
 // Xeneon Control Center: rules with slap fire when three keys go down within SlapWindow seconds (a palm on the keys).
 bool AnySlap=false;for(int32 I=0;I<Rules.Num();I++)if(Flag(Rules[I]->AsObject(),TEXT("slap"),false))AnySlap=true;
 if(AnySlap){B.Variable(TEXT("SlapPress1"),Float,TEXT("-10"));B.Variable(TEXT("SlapPress2"),Float,TEXT("-10"));}
 for(int32 I=0;I<Rules.Num();I++){auto R=Rules[I]->AsObject();if(Str(R,TEXT("effect"))!=TEXT("investigate"))continue;FString P=FString::Printf(TEXT("Curious%d_"),I);B.Variable(*(P+TEXT("Key")),CursorType,TEXT("0"));B.Variable(*(P+TEXT("Time")),Float,TEXT("100000000"));B.Variable(*(P+TEXT("Point")),Vector,TEXT("(X=0,Y=0,Z=0)"));B.Variable(*(P+TEXT("Blend")),Float,TEXT("0"));}
 if(NativeGame(Layer))GameVariables(B,Layer,Float);
 auto* Tick=B.Event(TEXT("ReceiveTick"));auto* TickSequence=B.Node<UK2Node_ExecutionSequence>();TickSequence->AllocateDefaultPins();if(NativeGame(Layer))TickSequence->AddInputPin();B.Connect(B.Pin(Tick,TEXT("then")),B.Pin(TickSequence,TEXT("execute")));
 auto* NeedBind=B.Branch(B.Unary(TEXT("Not_PreBool"),B.Get(TEXT("InputBound"))),TickSequence->GetThenPinGivenIndex(0));auto* Receiver=B.Call(USkinCreatorLibrary::StaticClass(),TEXT("GetKeyEventReceiver"));auto* Valid=B.Call(UKismetSystemLibrary::StaticClass(),TEXT("IsValid"));B.Input(Valid,TEXT("Object"),B.Pin(Receiver,TEXT("ReturnValue")));auto* ReceiverReady=B.Branch(B.Pin(Valid,TEXT("ReturnValue")),B.Pin(NeedBind,TEXT("then")));auto* Bind=B.Node<UK2Node_AddDelegate>();auto* Delegate=FindFProperty<FMulticastDelegateProperty>(UKeyEventReceiver::StaticClass(),TEXT("OnKeyEvent"));if(!Delegate)return nullptr;Bind->SetFromProperty(Delegate,false,UKeyEventReceiver::StaticClass());Bind->AllocateDefaultPins();
 auto* Key=B.Node<UK2Node_CustomEvent>();Key->CustomFunctionName=TEXT("StudioLayerKeyEvent");Key->AllocateDefaultPins();FEdGraphPinType Byte;Byte.PinCategory=UEdGraphSchema_K2::PC_Byte;FEdGraphPinType Int;Int.PinCategory=UEdGraphSchema_K2::PC_Int;Key->CreateUserDefinedPin(TEXT("HCode"),Byte,EGPD_Output);Key->CreateUserDefinedPin(TEXT("IsActuated"),Bool,EGPD_Output);Key->CreateUserDefinedPin(TEXT("Percentage"),Int,EGPD_Output);
 B.Connect(B.Pin(ReceiverReady,TEXT("then")),B.Pin(Bind,TEXT("execute")));B.Connect(B.Pin(Receiver,TEXT("ReturnValue")),B.Pin(Bind,TEXT("self")));B.Connect(B.Pin(Key,TEXT("OutputDelegate")),B.Pin(Bind,TEXT("Delegate")));B.Set(TEXT("InputBound"),FString(TEXT("True")),B.Pin(Bind,TEXT("then")));
 V Code=B.Pin(Key,TEXT("HCode")),Actuated=B.Pin(Key,TEXT("IsActuated")),Index=B.Unary(TEXT("Conv_ByteToInt"),Code,TEXT("InByte"));
 auto* HeldGet=B.Node<UK2Node_GetArrayItem>();HeldGet->AllocateDefaultPins();B.Connect(B.Get(TEXT("HeldCodes")).Pin,HeldGet->GetTargetArrayPin());B.Input(HeldGet,TEXT("Dimension 1"),Index);UEdGraphPin* KeyThen=B.Pin(Key,TEXT("then"));UK2Node_ExecutionSequence* DeepSequence=nullptr;int32 DeepIndex=0;
 if(DeepCount){auto* KeySequence=B.Node<UK2Node_ExecutionSequence>();KeySequence->AllocateDefaultPins();B.Connect(KeyThen,B.Pin(KeySequence,TEXT("execute")));DeepSequence=B.Node<UK2Node_ExecutionSequence>();DeepSequence->AllocateDefaultPins();while(DeepSequence->Pins.Num()-1<DeepCount)DeepSequence->AddInputPin();B.Connect(KeySequence->GetThenPinGivenIndex(0),B.Pin(DeepSequence,TEXT("execute")));KeyThen=KeySequence->GetThenPinGivenIndex(1);}
 V PressDepth=Div(B,B.Unary(TEXT("Conv_IntToFloat"),B.Pin(Key,TEXT("Percentage")),TEXT("InInt")),100.f);
 auto SetFired=[&](int32 Rule,bool Value,UEdGraphPin* At)->UEdGraphPin*{auto* N=B.Node<UK2Node_CallArrayFunction>();N->SetFromFunction(UKismetArrayLibrary::StaticClass()->FindFunctionByName(TEXT("Array_Set")));N->AllocateDefaultPins();B.Input(N,TEXT("TargetArray"),B.Get(*FString::Printf(TEXT("DeepFired%d"),Rule)));B.Input(N,TEXT("Index"),Index);B.Input(N,TEXT("Item"),B.Unary(TEXT("Not_PreBool"),FString(Value?TEXT("False"):TEXT("True"))));B.Connect(At,B.Pin(N,TEXT("execute")));return B.Pin(N,TEXT("then"));};
 auto* Edge=B.Branch(B.Math(TEXT("NotEqual_BoolBool"),HeldGet->GetResultPin(),Actuated),KeyThen);
 auto* HeldSet=B.Node<UK2Node_CallArrayFunction>();HeldSet->SetFromFunction(UKismetArrayLibrary::StaticClass()->FindFunctionByName(TEXT("Array_Set")));HeldSet->AllocateDefaultPins();B.Input(HeldSet,TEXT("TargetArray"),B.Get(TEXT("HeldCodes")));B.Input(HeldSet,TEXT("Index"),Index);B.Input(HeldSet,TEXT("Item"),Actuated);B.Connect(B.Pin(Edge,TEXT("then")),B.Pin(HeldSet,TEXT("execute")));
 auto* KeyPosition=B.Call(USkinCreatorLibrary::StaticClass(),TEXT("GetPositionByKeyIndex"));B.Input(KeyPosition,TEXT("KeyIndex"),Code);auto* Break=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakVector2D"));B.Input(Break,TEXT("InVec"),B.Pin(KeyPosition,TEXT("ReturnValue")));
 const float ScaleX=Num(Layer,TEXT("nativePositionScaleX"),1),ScaleY=Num(Layer,TEXT("nativePositionScaleY"),1),OffsetX=Num(Layer,TEXT("nativePositionOffsetX"),0),OffsetY=Num(Layer,TEXT("nativePositionOffsetY"),0);
 V KeyX=Add(B,Mul(B,B.Pin(Break,TEXT("X")),ScaleX),OffsetX),KeyY=Add(B,Mul(B,B.Pin(Break,TEXT("Y")),ScaleY),OffsetY),WorldKey=B.Vector(Sub(B,KeyX,960.f),Sub(B,KeyY,275.f),Depth);
 auto* RuleSequence=B.Node<UK2Node_ExecutionSequence>();RuleSequence->AllocateDefaultPins();const int32 SlapPin=Rules.Num()+(NativeGame(Layer)||Str(Layer,TEXT("type"))==TEXT("heatmap")?1:0);const int32 RecordPin=SlapPin+(AnySlap?1:0);while(RuleSequence->Pins.Num()-1<RecordPin+1)RuleSequence->AddInputPin();
 if(AnySlap){auto* Down=B.Branch(B.Math(TEXT("BooleanAND"),Actuated,B.Unary(TEXT("Not_PreBool"),B.Get(TEXT("Bouncing")))),RuleSequence->GetThenPinGivenIndex(SlapPin));UEdGraphPin* At=B.Set(TEXT("SlapPress2"),B.Get(TEXT("SlapPress1")),B.Pin(Down,TEXT("then")));B.Set(TEXT("SlapPress1"),B.Time(),At);}// Xeneon Control Center: a key that springs up and straight back down within 0.08 s (rapid trigger chatter while it is held)
 // stays one hold for the koi: the re-press picks no new feeder, sends no koi cue, counts toward no slap, and cancels the koi
 // let-go it just sent. Everything else (games, heatmaps, other effects) still sees the press, so fast deliberate taps work.
 V KeyNumber=B.Unary(TEXT("Conv_IntToFloat"),Index,TEXT("InInt"));
 V Bounce=B.Math(TEXT("BooleanAND"),Actuated,B.Math(TEXT("BooleanAND"),B.Math(TEXT("EqualEqual_FloatFloat"),KeyNumber,B.Get(TEXT("LastUpKey"))),B.Math(TEXT("Less_FloatFloat"),Sub(B,B.Time(),B.Get(TEXT("LastUpTime"))),.08f)));
 UEdGraphPin* Marked=B.Set(TEXT("Bouncing"),Bounce,B.Pin(HeldSet,TEXT("then")));auto* IsBounce=B.Branch(B.Get(TEXT("Bouncing")),Marked);UEdGraphPin* Cancel=B.Pin(IsBounce,TEXT("then"));
 for(int32 I=0;I<Rules.Num();I++)if(Str(Rules[I]->AsObject(),TEXT("trigger"))==TEXT("keyUp")&&Str(Rules[I]->AsObject(),TEXT("koiCue"))!=TEXT(""))Cancel=B.Parameter(Collection,FString::Printf(TEXT("R%d_Time"),I),V(-1000.f),Cancel);
 auto* GoesUp=B.Branch(B.Unary(TEXT("Not_PreBool"),Actuated),B.Pin(IsBounce,TEXT("else")));
 UEdGraphPin* Noted=B.Set(TEXT("LastUpKey"),KeyNumber,B.Pin(GoesUp,TEXT("then")));Noted=B.Set(TEXT("LastUpTime"),B.Time(),Noted);
 B.Connect(Noted,B.Pin(RuleSequence,TEXT("execute")));B.Connect(B.Pin(GoesUp,TEXT("else")),B.Pin(RuleSequence,TEXT("execute")));B.Connect(Cancel,B.Pin(RuleSequence,TEXT("execute")));
 // Xeneon Control Center: after the rules, note this press, so quick repeat taps of one key keep the fish that is already coming (see lottery).
 {auto* Real=B.Branch(B.Math(TEXT("BooleanAND"),Actuated,B.Unary(TEXT("Not_PreBool"),B.Get(TEXT("Bouncing")))),RuleSequence->GetThenPinGivenIndex(RecordPin));B.Set(TEXT("LastDownTime"),B.Time(),B.Set(TEXT("LastDownKey"),KeyNumber,B.Pin(Real,TEXT("then"))));}
 if(Str(Layer,TEXT("type"))==TEXT("heatmap"))HeatmapInput(B,Layer,Collection,Actuated,WorldKey,RuleSequence->GetThenPinGivenIndex(Rules.Num()));
 if(NativeGame(Layer)){GameInput(B,Layer,Actuated,KeyX,KeyY,RuleSequence->GetThenPinGivenIndex(Rules.Num()));GameTick(B,Layer,Collection,B.Pin(Tick,TEXT("DeltaSeconds")),TickSequence->GetThenPinGivenIndex(2));}
 // Xeneon Control Center: the koi picture's swimming rhythm (device_xcc_effects.py koi_image), after the motion above has set
 // SwimSpeed. KoiBeat is the tail beat's phase, run on here so the beat quickens with speed (lazy at a glide, fast in flight)
 // and slows while turning; KoiAmp how wide the body wave swings; KoiTurn how hard the fish is turning (-1 to 1, signed as
 // its yaw), which bends the body into the turn. Each fish has its own pace and glide rhythm, so no two beat in step.
 // Rising and sinking (koiRise, in koiDepth units, at koiRiseRate radians a second from koiRisePhase): each koi drifts a
 // little deeper and back over 40 to 65 s. Its shader works out the same from the time (no parameter to write each frame,
 // which costs the keyboard); the actor's scale follows here (Pulse).
 const bool Koi=Str(Layer,TEXT("imageMotion"))==TEXT("koi")&&!Text,Gulper=Koi&&Flag(Layer,TEXT("koiGulp"),false);
 const float KoiRiseAmt=Koi?FMath::Clamp(Num(Layer,TEXT("koiRise"),0),0.f,.3f):0.f,KoiRiseRate=Num(Layer,TEXT("koiRiseRate"),.12f),KoiRisePhase=Num(Layer,TEXT("koiRisePhase"),0);
 if(Koi)
 {
  const uint32 KoiSeed=uint32(Num(Layer,TEXT("seed"),1729));const float KoiDepth=FMath::Clamp(Num(Layer,TEXT("koiDepth"),0),0.f,1.f);
  const float Own=(.88f+Rand(KoiSeed,91)*.24f)*(1.f-KoiDepth*.25f),GlidePhase=Rand(KoiSeed,92)*6.2832f,GlideRate=.35f+Rand(KoiSeed,93)*.16f;
  B.Variable(TEXT("KoiBeatV"),Float,FString::SanitizeFloat(Rand(KoiSeed,94)*6.2832f));B.Variable(TEXT("KoiAmpV"),Float,TEXT("0.6"));B.Variable(TEXT("KoiTurnV"),Float,TEXT("0"));B.Variable(TEXT("KoiLastYaw"),Float,FString::SanitizeFloat(Rotation));
  if(Gulper){B.Variable(TEXT("KoiGulpAt"),Float,TEXT("-1000"));B.Variable(TEXT("KoiNextGulp"),Float,FString::SanitizeFloat(5.f+Rand(KoiSeed,97)*15.f));}
  TickSequence->AddInputPin();UEdGraphPin* At=TickSequence->GetThenPinGivenIndex(TickSequence->Pins.Num()-2);
  V Delta=B.Clamp(B.Pin(Tick,TEXT("DeltaSeconds")),.001f,.1f);
  auto* Facing=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakRotator"));B.Input(Facing,TEXT("InRot"),B.Pin(B.Call(AActor::StaticClass(),TEXT("K2_GetActorRotation")),TEXT("ReturnValue")));V Yaw=B.Pin(Facing,TEXT("Yaw"));
  auto* Wrap=B.Call(UKismetMathLibrary::StaticClass(),TEXT("NormalizeAxis"));B.Input(Wrap,TEXT("Angle"),Sub(B,Yaw,B.Get(TEXT("KoiLastYaw"))));
  V TurnAim=B.Clamp(Div(B,Div(B,B.Pin(Wrap,TEXT("ReturnValue")),Delta),90.f),-1.f,1.f);
  auto* TurnEase=B.Call(UKismetMathLibrary::StaticClass(),TEXT("FInterpTo"));B.Input(TurnEase,TEXT("Current"),B.Get(TEXT("KoiTurnV")));B.Input(TurnEase,TEXT("Target"),TurnAim);B.Input(TurnEase,TEXT("DeltaTime"),Delta);B.Input(TurnEase,TEXT("InterpSpeed"),3.f);
  At=B.Set(TEXT("KoiTurnV"),B.Pin(TurnEase,TEXT("ReturnValue")),At);At=B.Set(TEXT("KoiLastYaw"),Yaw,At);
  // Pace 1 is cruising (about 110 units a second); a fleeing fish reaches 3 to 4.
  V Pace=B.Clamp(Div(B,B.Get(TEXT("SwimSpeed")),110.f),0.f,4.f);
  V Glide=Add(B,.3f,Mul(B,.7f,Smooth(B,Div(B,Add(B,B.Unary(TEXT("Sin"),Add(B,Mul(B,B.Time(),GlideRate),GlidePhase)),.35f),.9f))));
  V Turning=Sub(B,1.f,Mul(B,.45f,B.Unary(TEXT("Abs"),B.Get(TEXT("KoiTurnV")))));
  V Rate=Mul(B,Mul(B,Mul(B,Add(B,Add(B,1.6f,Mul(B,2.6f,B.Clamp(Pace,0.f,1.3f))),Mul(B,3.4f,B.Clamp(Sub(B,Pace,1.3f),0.f,2.7f))),Add(B,.5f,Mul(B,.5f,Glide))),Turning),Own);
  // The phase wraps every 8 pi x 40, a whole number of turns for every multiple of it the shader uses (1, 1/2, 1/4).
  At=B.Set(TEXT("KoiBeatV"),B.Math(TEXT("Percent_FloatFloat"),Add(B,B.Get(TEXT("KoiBeatV")),Mul(B,Delta,Rate)),1005.3096f),At);
  V AmpAim=Mul(B,Mul(B,Add(B,.35f,Mul(B,.65f,B.Clamp(Pace,0.f,1.25f))),Glide),Turning);
  auto* AmpEase=B.Call(UKismetMathLibrary::StaticClass(),TEXT("FInterpTo"));B.Input(AmpEase,TEXT("Current"),B.Get(TEXT("KoiAmpV")));B.Input(AmpEase,TEXT("Target"),AmpAim);B.Input(AmpEase,TEXT("DeltaTime"),Delta);B.Input(AmpEase,TEXT("InterpSpeed"),2.f);
  At=B.Set(TEXT("KoiAmpV"),B.Pin(AmpEase,TEXT("ReturnValue")),At);
  At=B.Parameter(Collection,TEXT("KoiBeat"),B.Get(TEXT("KoiBeatV")),At);At=B.Parameter(Collection,TEXT("KoiAmp"),B.Get(TEXT("KoiAmpV")),At);At=B.Parameter(Collection,TEXT("KoiTurn"),B.Get(TEXT("KoiTurnV")),At);
  // Gulping at the surface (koiGulp, pondSlot): now and then, 14 to 34 s apart, while in view, near the surface and calm, a
  // large koi slows (the roam's pace reads KoiGulpAt), opens its mouth (KoiGulp) and leaves rings where its head was, drawn
  // by the water layer (device_xcc_effects.py pond_surface) from the shared MPC_Pond (a material reads at most two
  // collections). Written only when it gulps: a parameter written every frame costs the keyboard.
  const int32 PondSlot=int32(Num(Layer,TEXT("pondSlot"),-1));
  UMaterialParameterCollection* Pond=Gulper&&PondSlot>=0?LoadObject<UMaterialParameterCollection>(nullptr,TEXT("/Game/Companion/MPC_Pond.MPC_Pond")):nullptr;
  if(Pond)
  {
   V KoiFed(0.f);if(Flag(Layer,TEXT("koiFeeder"),false))KoiFed=B.Clamp(B.ReadParameter(Collection,TEXT("KoiSurface"),At));
   V Shift=Mul(B,KoiRiseAmt,B.Unary(TEXT("Sin"),Add(B,Mul(B,B.Time(),KoiRiseRate),KoiRisePhase)));
   V Ahead=B.Unary(TEXT("GetForwardVector"),B.Pin(B.Call(AActor::StaticClass(),TEXT("K2_GetActorRotation")),TEXT("ReturnValue")),TEXT("InRot"));
   auto* HeadAt=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakVector"));B.Input(HeadAt,TEXT("InVec"),B.Math(TEXT("Add_VectorVector"),B.Pin(B.Call(AActor::StaticClass(),TEXT("K2_GetActorLocation")),TEXT("ReturnValue")),B.Math(TEXT("Multiply_VectorFloat"),Ahead,Width*.46f)));
   V HX=B.Pin(HeadAt,TEXT("X")),HY=B.Pin(HeadAt,TEXT("Y"));const FString P=FString::Printf(TEXT("P%d_"),PondSlot);
   V InView=B.Math(TEXT("BooleanAND"),B.Math(TEXT("Less_FloatFloat"),B.Unary(TEXT("Abs"),HX),860.f),B.Math(TEXT("Less_FloatFloat"),B.Unary(TEXT("Abs"),HY),230.f));
   V Calm=B.Math(TEXT("BooleanAND"),B.Math(TEXT("BooleanAND"),B.Math(TEXT("Less_FloatFloat"),Shift,.03f),B.Math(TEXT("Less_FloatFloat"),KoiFed,.05f)),B.Math(TEXT("Less_FloatFloat"),B.Get(TEXT("SwimSpeed")),180.f));
   auto* Due=B.Branch(B.Math(TEXT("BooleanAND"),B.Math(TEXT("Greater_FloatFloat"),B.Time(),B.Get(TEXT("KoiNextGulp"))),B.Math(TEXT("BooleanAND"),InView,Calm)),At);UEdGraphPin* G=B.Pin(Due,TEXT("then"));
   G=B.Set(TEXT("KoiGulpAt"),B.Time(),G);G=B.Set(TEXT("KoiNextGulp"),Add(B,B.Get(TEXT("KoiGulpAt")),Add(B,14.f,Mul(B,20.f,B.Pin(B.Call(UKismetMathLibrary::StaticClass(),TEXT("RandomFloat")),TEXT("ReturnValue"))))),G);
   G=B.Parameter(Collection,TEXT("KoiGulp"),B.Get(TEXT("KoiGulpAt")),G);G=B.Parameter(Pond,P+TEXT("G"),B.Get(TEXT("KoiGulpAt")),G);G=B.Parameter(Pond,P+TEXT("GX"),HX,G);B.Parameter(Pond,P+TEXT("GY"),HY,G);
  }
 }
 // Xeneon Control Center: a test build's frame rate meter (device_xcc_effects.py fps_meter). Each Tick's frame time as a rate,
 // smoothed over about half a second (XcFps), and the slowest recent frame as a rate, climbing back 3 fps a second (XcFpsLow).
 if(Flag(Layer,TEXT("fpsMeter"),false))
 {
  B.Variable(TEXT("FpsSmooth"),Float,TEXT("30"));B.Variable(TEXT("FpsLow"),Float,TEXT("30"));
  TickSequence->AddInputPin();UEdGraphPin* At=TickSequence->GetThenPinGivenIndex(TickSequence->Pins.Num()-2);
  V Delta=B.Math(TEXT("FMax"),B.Pin(Tick,TEXT("DeltaSeconds")),.001f),Rate=Div(B,1.f,Delta);
  At=B.Set(TEXT("FpsSmooth"),Add(B,B.Get(TEXT("FpsSmooth")),Mul(B,Sub(B,Rate,B.Get(TEXT("FpsSmooth"))),B.Clamp(Mul(B,Delta,2.f)))),At);
  At=B.Set(TEXT("FpsLow"),B.Math(TEXT("FMin"),Rate,Add(B,B.Get(TEXT("FpsLow")),Mul(B,Delta,3.f))),At);
  At=B.Parameter(Collection,TEXT("XcFps"),B.Get(TEXT("FpsSmooth")),At);B.Parameter(Collection,TEXT("XcFpsLow"),B.Get(TEXT("FpsLow")),At);
 }
 for(int32 I=0;I<Rules.Num();I++)
 {
  auto R=Rules[I]->AsObject();if(!R.IsValid())return nullptr;FString Effect=Str(R,TEXT("effect")),Trigger=Str(R,TEXT("trigger"));V Match=Trigger==TEXT("keyUp")?B.Unary(TEXT("Not_PreBool"),Actuated):Actuated;
  const TArray<TSharedPtr<FJsonValue>>* Codes=nullptr;if(R->TryGetArrayField(TEXT("nativeKeys"),Codes)&&Codes->Num()){V Group(FString(TEXT("False")));for(const auto& Item:*Codes){auto* Eq=B.Call(UKismetMathLibrary::StaticClass(),TEXT("EqualEqual_ByteByte"));B.Input(Eq,TEXT("A"),Code);B.Input(Eq,TEXT("B"),FString::FromInt(FMath::Clamp(int32(Item->AsNumber()),0,255)));Group=B.Math(TEXT("BooleanOR"),Group,B.Pin(Eq,TEXT("ReturnValue")));}Match=B.Math(TEXT("BooleanAND"),Match,Group);}
  const TArray<TSharedPtr<FJsonValue>>* KeyRects=nullptr;if(R->TryGetArrayField(TEXT("nativeKeyRects"),KeyRects)&&KeyRects->Num()){V Group(FString(TEXT("False")));for(const auto& Item:*KeyRects){auto Rect=Item->AsObject();float Left=Num(Rect,TEXT("x"),0),Top=Num(Rect,TEXT("y"),0),Right=Left+Num(Rect,TEXT("width"),0),Bottom=Top+Num(Rect,TEXT("height"),0);V InX=B.Math(TEXT("BooleanAND"),B.Math(TEXT("GreaterEqual_FloatFloat"),KeyX,Left),B.Math(TEXT("Less_FloatFloat"),KeyX,Right)),InY=B.Math(TEXT("BooleanAND"),B.Math(TEXT("GreaterEqual_FloatFloat"),KeyY,Top),B.Math(TEXT("Less_FloatFloat"),KeyY,Bottom));Group=B.Math(TEXT("BooleanOR"),Group,B.Math(TEXT("BooleanAND"),InX,InY));}Match=B.Math(TEXT("BooleanAND"),Match,Group);}
  if(Effect==TEXT("investigate")||Str(R,TEXT("koiCue"))!=TEXT("")||Flag(R,TEXT("slap"),false))Match=B.Math(TEXT("BooleanAND"),Match,B.Unary(TEXT("Not_PreBool"),B.Get(TEXT("Bouncing"))));
  // Xeneon Control Center: lottery: of N fish with lotteryIndex 0..N-1, only the one the press time picks answers.
  if(Num(R,TEXT("lottery"),0)>1){Match=B.Math(TEXT("BooleanAND"),Match,B.Unary(TEXT("Not_PreBool"),B.Math(TEXT("BooleanAND"),B.Math(TEXT("EqualEqual_FloatFloat"),KeyNumber,B.Get(TEXT("LastDownKey"))),B.Math(TEXT("Less_FloatFloat"),Sub(B,B.Time(),B.Get(TEXT("LastDownTime"))),2.f))));auto* Pick=B.Call(UKismetMathLibrary::StaticClass(),TEXT("EqualEqual_IntInt"));B.Input(Pick,TEXT("A"),B.Unary(TEXT("FTrunc"),Mul(B,B.Unary(TEXT("Fraction"),Mul(B,B.Time(),7.31f)),Num(R,TEXT("lottery"),0)-.001f)));B.Input(Pick,TEXT("B"),FString::FromInt(int32(Num(R,TEXT("lotteryIndex"),0))));Match=B.Math(TEXT("BooleanAND"),Match,B.Pin(Pick,TEXT("ReturnValue")));}
  if(Flag(R,TEXT("slap"),false))Match=B.Math(TEXT("BooleanAND"),Match,B.Math(TEXT("LessEqual_FloatFloat"),Sub(B,B.Time(),B.Get(TEXT("SlapPress2"))),FMath::Clamp(Num(R,TEXT("slapWindow"),.06f),.02f,.2f)));
  const float MinDepth=FMath::Clamp(Num(R,TEXT("minDepth"),0),0.f,1.f);UEdGraphPin* RuleStart=RuleSequence->GetThenPinGivenIndex(I);
  if(MinDepth>0&&DeepSequence){auto* LetGo=B.Branch(B.Unary(TEXT("Not_PreBool"),Actuated),RuleStart);SetFired(I,false,B.Pin(LetGo,TEXT("then")));RuleStart=DeepSequence->GetThenPinGivenIndex(DeepIndex++);
   auto* Fired=B.Node<UK2Node_GetArrayItem>();Fired->AllocateDefaultPins();B.Connect(B.Get(*FString::Printf(TEXT("DeepFired%d"),I)).Pin,Fired->GetTargetArrayPin());B.Input(Fired,TEXT("Dimension 1"),Index);
   Match=B.Math(TEXT("BooleanAND"),B.Math(TEXT("BooleanAND"),Actuated,Match),B.Math(TEXT("BooleanAND"),B.Math(TEXT("GreaterEqual_FloatFloat"),PressDepth,MinDepth),B.Unary(TEXT("Not_PreBool"),Fired->GetResultPin())));}
  auto* RuleBranch=B.Branch(Match,RuleStart);UEdGraphPin* Exec=B.Pin(RuleBranch,TEXT("then"));if(MinDepth>0&&DeepSequence)Exec=SetFired(I,true,Exec);FString Prefix=FString::Printf(TEXT("R%d_"),I);const float Strength=FMath::Clamp(Num(R,TEXT("strength"),1)*Num(Layer,TEXT("reactivity"),1),0.f,8.f);
  if(Effect==TEXT("investigate"))
  {FString P=FString::Printf(TEXT("Curious%d_"),I);V Location=B.Pin(B.Call(AActor::StaticClass(),TEXT("K2_GetActorLocation")),TEXT("ReturnValue")),Distance=B.Unary(TEXT("VSizeXY"),B.Math(TEXT("Subtract_VectorVector"),Location,WorldKey));auto* Near=B.Branch(B.Math(TEXT("Less_FloatFloat"),Distance,Num(R,TEXT("radius"),700)),Exec);Exec=B.Pin(Near,TEXT("then"));Exec=B.Set(*(P+TEXT("Key")),Index,Exec);Exec=B.Set(*(P+TEXT("Time")),B.Time(),Exec);Exec=B.Set(*(P+TEXT("Point")),WorldKey,Exec);}
  else if(Effect==TEXT("flee"))
  {
   V Location=B.Pin(B.Call(AActor::StaticClass(),TEXT("K2_GetActorLocation")),TEXT("ReturnValue")),Away=B.Math(TEXT("Subtract_VectorVector"),Location,WorldKey),Distance=B.Unary(TEXT("VSizeXY"),Away),Radius=Num(R,TEXT("radius"),260);
   auto* Near=B.Branch(B.Math(TEXT("Less_FloatFloat"),Distance,Radius),Exec);Exec=B.Pin(Near,TEXT("then"));
   const float Angle=Rand(uint32(Num(Layer,TEXT("seed"),1729)),31)*2*PI;V Biased=B.Math(TEXT("Add_VectorVector"),Away,B.Vector(FMath::Cos(Angle)*.001f,FMath::Sin(Angle)*.001f,0.f));auto* Normalize=B.Call(UKismetMathLibrary::StaticClass(),TEXT("Normal"));B.Input(Normalize,TEXT("A"),Biased);B.Input(Normalize,TEXT("Tolerance"),FString(TEXT("0.000000000001")));V Direction=B.Pin(Normalize,TEXT("ReturnValue"));
   V Falloff=Sub(B,1.f,Smooth(B,Div(B,Distance,Radius))),DistanceOut=Mul(B,FMath::Min(600.f,Num(R,TEXT("distance"),180)*Strength),Falloff),Goal=B.Math(TEXT("Multiply_VectorFloat"),Direction,DistanceOut);
   auto* DirectionParts=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakVector"));B.Input(DirectionParts,TEXT("InVec"),Direction);auto* EscapeAngle=B.Call(UKismetMathLibrary::StaticClass(),TEXT("DegAtan2"));B.Input(EscapeAngle,TEXT("X"),B.Pin(DirectionParts,TEXT("X")));B.Input(EscapeAngle,TEXT("Y"),B.Pin(DirectionParts,TEXT("Y")));
   Exec=B.Set(TEXT("FleeYaw"),B.Pin(EscapeAngle,TEXT("ReturnValue")),Exec);Exec=B.Set(TEXT("FleeGoal"),B.Math(TEXT("Add_VectorVector"),B.Math(TEXT("Multiply_VectorFloat"),B.Get(TEXT("FleeGoal")),.45f),B.Math(TEXT("Multiply_VectorFloat"),Goal,.55f)),Exec);Exec=B.Set(TEXT("FleeDuration"),Num(R,TEXT("duration"),1.4f),Exec);Exec=B.Set(TEXT("FleeTime"),B.Time(),Exec);
  }
  else if(Effect==TEXT("toggle"))
  {
   Exec=B.Set(TEXT("SkinVisible"),B.Unary(TEXT("Not_PreBool"),B.Get(TEXT("SkinVisible"))),Exec);auto* Hidden=B.Call(AActor::StaticClass(),TEXT("SetActorHiddenInGame"));B.Input(Hidden,TEXT("bNewHidden"),B.Unary(TEXT("Not_PreBool"),B.Get(TEXT("SkinVisible"))));B.Connect(Exec,B.Pin(Hidden,TEXT("execute")));
  }
  else{Exec=B.Parameter(Collection,Prefix+TEXT("Time"),B.Time(),Exec);Exec=B.Parameter(Collection,Prefix+TEXT("X"),KeyX,Exec);Exec=B.Parameter(Collection,Prefix+TEXT("Y"),KeyY,Exec);Exec=B.Parameter(Collection,Prefix+TEXT("Strength"),Strength,Exec);
   if(Effect!=TEXT("pulse")&&Effect!=TEXT("launch")){
    FString Cursor=FString::Printf(TEXT("EventCursor%d"),I);auto* String=B.Call(UKismetStringLibrary::StaticClass(),TEXT("Conv_IntToString"));B.Input(String,TEXT("InInt"),B.Get(*Cursor));auto* Start=B.Call(UKismetStringLibrary::StaticClass(),TEXT("Concat_StrStr"));B.Input(Start,TEXT("A"),Prefix+TEXT("H"));B.Input(Start,TEXT("B"),B.Pin(String,TEXT("ReturnValue")));
    auto Store=[&](const TCHAR* Field,V Value){auto* Join=B.Call(UKismetStringLibrary::StaticClass(),TEXT("Concat_StrStr"));B.Input(Join,TEXT("A"),B.Pin(Start,TEXT("ReturnValue")));B.Input(Join,TEXT("B"),FString(TEXT("_"))+Field);auto* Name=B.Call(UKismetStringLibrary::StaticClass(),TEXT("Conv_StringToName"));B.Input(Name,TEXT("InString"),B.Pin(Join,TEXT("ReturnValue")));Exec=B.NamedParameter(Collection,B.Pin(Name,TEXT("ReturnValue")),Value,Exec);};
    Store(TEXT("Time"),B.Time());Store(TEXT("X"),KeyX);Store(TEXT("Y"),KeyY);Store(TEXT("Strength"),Strength);Exec=B.Set(*Cursor,B.Math(TEXT("Percent_IntInt"),B.Math(TEXT("Add_IntInt"),B.Get(*Cursor),FString(TEXT("1"))),FString(TEXT("4"))),Exec);
   }
  }
 }
 V Time=B.Time(),Clock=Flag(Layer,TEXT("nativeLoop"),true)?B.Math(TEXT("Percent_FloatFloat"),Time,Num(Layer,TEXT("nativeDuration"),12)):Time;V TrackW=Timeline(B,Layer,TEXT("width"),Clock,Width),TrackH=Timeline(B,Layer,TEXT("height"),Clock,Height),TrackX=Sub(B,Add(B,Timeline(B,Layer,TEXT("x"),Clock,0),Mul(B,TrackW,.5f)),960.f),TrackY=Sub(B,Add(B,Timeline(B,Layer,TEXT("y"),Clock,0),Mul(B,TrackH,.5f)),275.f);V DX(0.f),DY(0.f),Yaw=Timeline(B,Layer,TEXT("rotation"),Clock,Rotation);const TSharedPtr<FJsonObject>* MotionPtr=nullptr;TSharedPtr<FJsonObject> Motion;if(Layer->TryGetObjectField(TEXT("motion"),MotionPtr))Motion=*MotionPtr;FString Type=Str(Motion,TEXT("type"),TEXT("none"));const float Speed=Num(Motion,TEXT("speed"),1),Distance=Num(Motion,TEXT("distance"),80);const uint32 Seed=uint32(Num(Layer,TEXT("seed"),1729));
 // Xeneon Control Center: fish keep apart only from their own school (schoolLevel), as far as schoolSpace, as hard as schoolForce.
 const int32 SchoolLevel=int32(Num(Layer,TEXT("schoolLevel"),-1));const FString SchoolTag=SchoolLevel>=0?FString::Printf(TEXT("StudioSwimmer%d"),SchoolLevel):FString(TEXT("StudioSwimmer"));const float SchoolSpace=FMath::Clamp(Num(Layer,TEXT("schoolSpace"),320),60.f,900.f),SchoolForce=FMath::Clamp(Num(Layer,TEXT("schoolForce"),650),0.f,3000.f);
 if(Type!=TEXT("none")&&Speed>0&&Distance>0)
 {
  const float Phase=Rand(Seed,21)*2*PI,Rate=Speed*(Type==TEXT("drift")?.17f:Type==TEXT("orbit")?.24f:.32f)*(.85f+Rand(Seed,22)*.3f);V U=Add(B,Phase,Mul(B,Time,Rate)),Sin=B.Unary(TEXT("Sin"),U),Cos=B.Unary(TEXT("Cos"),U),VX,VY;
  if(Type==TEXT("roam")){V Q=Add(B,Mul(B,U,.618f),Phase*.7f);DX=Mul(B,Distance,Add(B,Mul(B,.42f,Sub(B,Sin,FMath::Sin(Phase))),Mul(B,.12f,Sub(B,B.Unary(TEXT("Sin"),Q),FMath::Sin(Phase*1.318f)))));V RoamPhaseY=Add(B,Mul(B,U,.731f),Phase);DY=Mul(B,Distance*.13f,Sub(B,B.Unary(TEXT("Sin"),RoamPhaseY),FMath::Sin(Phase*1.731f)));VX=Add(B,Mul(B,.42f,Cos),Mul(B,.12f*.618f,B.Unary(TEXT("Cos"),Q)));VY=Mul(B,.13f*.731f,B.Unary(TEXT("Cos"),RoamPhaseY));}
  else if(Type==TEXT("orbit")){DX=Mul(B,.5f*Distance,Sub(B,Cos,FMath::Cos(Phase)));DY=Mul(B,.5f*Distance,Sub(B,Sin,FMath::Sin(Phase)));VX=Mul(B,-1.f,Sin);VY=Cos;}
  else if(Type==TEXT("swim")){DX=Mul(B,.45f*Distance,Sub(B,Sin,FMath::Sin(Phase)));DY=Mul(B,.17f*Distance,Sub(B,B.Unary(TEXT("Sin"),Mul(B,U,2.f)),FMath::Sin(2*Phase)));VX=Mul(B,.45f,Cos);VY=Mul(B,.34f,B.Unary(TEXT("Cos"),Mul(B,U,2.f)));}
  else{DX=Mul(B,.4f*Distance,Sub(B,Sin,FMath::Sin(Phase)));DY=Mul(B,.25f*Distance,Sub(B,Cos,FMath::Cos(Phase)));VX=Mul(B,.4f,Cos);VY=Mul(B,-.25f,Sin);}
  V A=Mul(B,Yaw,PI/180.f),CosA=B.Unary(TEXT("Cos"),A),SinA=B.Unary(TEXT("Sin"),A);V RX=Sub(B,Mul(B,DX,CosA),Mul(B,DY,SinA)),RY=Add(B,Mul(B,DX,SinA),Mul(B,DY,CosA));DX=RX;DY=RY;
  if(Flag(Motion,TEXT("turn"),true)){auto* Angle=B.Call(UKismetMathLibrary::StaticClass(),TEXT("DegAtan2"));B.Input(Angle,TEXT("X"),VX);B.Input(Angle,TEXT("Y"),VY);Yaw=Add(B,Yaw,B.Pin(Angle,TEXT("ReturnValue")));}
 }
 V Age=Sub(B,Time,B.Get(TEXT("FleeTime"))),Progress=B.Clamp(Div(B,Age,B.Get(TEXT("FleeDuration")))),Fade=Mul(B,Sub(B,1.f,Progress),Sub(B,1.f,Progress));auto* Interp=B.Call(UKismetMathLibrary::StaticClass(),TEXT("VInterpTo"));B.Input(Interp,TEXT("Current"),B.Get(TEXT("CurrentOffset")));B.Input(Interp,TEXT("Target"),B.Math(TEXT("Multiply_VectorFloat"),B.Get(TEXT("FleeGoal")),Fade));B.Input(Interp,TEXT("DeltaTime"),B.Pin(Tick,TEXT("DeltaSeconds")));B.Input(Interp,TEXT("InterpSpeed"),12.f);
 V Facing=B.Rotator(Yaw);
 if(Flag(Motion,TEXT("turn"),true)&&(Type!=TEXT("none")||Str(Layer,TEXT("type"))==TEXT("fish"))){auto* EscapeFacing=B.Call(UKismetMathLibrary::StaticClass(),TEXT("RLerp"));B.Input(EscapeFacing,TEXT("A"),Facing);B.Input(EscapeFacing,TEXT("B"),B.Rotator(B.Get(TEXT("FleeYaw"))));B.Input(EscapeFacing,TEXT("Alpha"),B.Clamp(Mul(B,Fade,3.f)));B.Input(EscapeFacing,TEXT("bShortestPath"),FString(TEXT("True")));auto* SmoothFacing=B.Call(UKismetMathLibrary::StaticClass(),TEXT("RInterpTo"));B.Input(SmoothFacing,TEXT("Current"),B.Pin(B.Call(AActor::StaticClass(),TEXT("K2_GetActorRotation")),TEXT("ReturnValue")));B.Input(SmoothFacing,TEXT("Target"),B.Pin(EscapeFacing,TEXT("ReturnValue")));B.Input(SmoothFacing,TEXT("DeltaTime"),B.Pin(Tick,TEXT("DeltaSeconds")));B.Input(SmoothFacing,TEXT("InterpSpeed"),10.f);Facing=B.Pin(SmoothFacing,TEXT("ReturnValue"));}
 UEdGraphPin* Exec=B.Set(TEXT("CurrentOffset"),B.Pin(Interp,TEXT("ReturnValue")),TickSequence->GetThenPinGivenIndex(1));V Position=B.Math(TEXT("Add_VectorVector"),B.Vector(Add(B,TrackX,DX),Add(B,TrackY,DY),Depth),B.Get(TEXT("CurrentOffset")));for(int32 I=0;I<Rules.Num();I++){
  auto R=Rules[I]->AsObject();if(Str(R,TEXT("effect"))!=TEXT("investigate"))continue;FString P=FString::Printf(TEXT("Curious%d_"),I);
  auto* Held=B.Node<UK2Node_GetArrayItem>();Held->AllocateDefaultPins();B.Connect(B.Get(TEXT("HeldCodes")).Pin,Held->GetTargetArrayPin());B.Input(Held,TEXT("Dimension 1"),B.Get(*(P+TEXT("Key"))));
  V HeldAmount=B.Unary(TEXT("Conv_BoolToFloat"),Held->GetResultPin(),TEXT("InBool")),Ready=Smooth(B,Div(B,Sub(B,Sub(B,Time,B.Get(*(P+TEXT("Time")))),Num(R,TEXT("delay"),2.5)),Type==TEXT("roam")?.8f:2.5f));if(Num(R,TEXT("stay"),0)>0)Ready=Mul(B,Ready,Sub(B,1.f,Smooth(B,Div(B,Sub(B,Sub(B,Sub(B,Time,B.Get(*(P+TEXT("Time")))),Num(R,TEXT("delay"),2.5)),Num(R,TEXT("stay"),0)),.8f))));
  auto* Blend=B.Call(UKismetMathLibrary::StaticClass(),TEXT("FInterpTo"));B.Input(Blend,TEXT("Current"),B.Get(*(P+TEXT("Blend"))));B.Input(Blend,TEXT("Target"),Mul(B,Mul(B,HeldAmount,Ready),FMath::Clamp(Num(R,TEXT("strength"),1)*Num(Layer,TEXT("reactivity"),1),0.f,1.f)));B.Input(Blend,TEXT("DeltaTime"),B.Pin(Tick,TEXT("DeltaSeconds")));B.Input(Blend,TEXT("InterpSpeed"),3.f);Exec=B.Set(*(P+TEXT("Blend")),B.Pin(Blend,TEXT("ReturnValue")),Exec);
  const float Angle=Rand(Seed,72)*2*PI,Radius=Num(R,TEXT("distance"),65);V Target=B.Math(TEXT("Add_VectorVector"),B.Get(*(P+TEXT("Point"))),B.Vector(FMath::Cos(Angle)*Radius,FMath::Sin(Angle)*Radius,0.f));
  Position=B.Math(TEXT("Add_VectorVector"),Position,B.Math(TEXT("Multiply_VectorFloat"),B.Math(TEXT("Subtract_VectorVector"),Target,Position),B.Get(*(P+TEXT("Blend")))));
  auto* Look=B.Call(UKismetMathLibrary::StaticClass(),TEXT("RLerp"));B.Input(Look,TEXT("A"),Facing);B.Input(Look,TEXT("B"),B.Rotator(Angle*180.f/PI+180.f));B.Input(Look,TEXT("Alpha"),B.Get(*(P+TEXT("Blend"))));B.Input(Look,TEXT("bShortestPath"),FString(TEXT("True")));Facing=B.Pin(Look,TEXT("ReturnValue"));
 }
 V Surface(0.f);
 if(Type==TEXT("roam")){
  // Integrate forward motion: reactions steer a destination, never teleport the body.
  V Current=B.Pin(B.Call(AActor::StaticClass(),TEXT("K2_GetActorLocation")),TEXT("ReturnValue"));
  V Wander=B.Vector(Add(B,Mul(B,TrackX,.35f),Mul(B,FMath::Clamp(Num(Layer,TEXT("roamWidth"),1050),200.f,2400.f),B.Unary(TEXT("Sin"),Add(B,Mul(B,Time,.07f+Rand(Seed,86)*.10f),Rand(Seed,81)*2*PI)))),Add(B,Mul(B,TrackY,.6f),Mul(B,FMath::Clamp(Num(Layer,TEXT("roamHeight"),150),0.f,400.f),B.Unary(TEXT("Sin"),Add(B,Mul(B,Time,.11f+Rand(Seed,87)*.13f),Rand(Seed,82)*2*PI)))),Depth);
  V Goal=Wander,Curiosity(0.f),CuriousGap(0.f),CuriousHead=Current,CuriousPoint=Current;
  for(int32 J=0;J<Rules.Num();J++){auto Rule=Rules[J]->AsObject();if(Str(Rule,TEXT("effect"))!=TEXT("investigate"))continue;FString P=FString::Printf(TEXT("Curious%d_"),J);Curiosity=B.Get(*(P+TEXT("Blend")));auto* Toward=B.Call(UKismetMathLibrary::StaticClass(),TEXT("Normal"));B.Input(Toward,TEXT("A"),B.Math(TEXT("Subtract_VectorVector"),B.Get(*(P+TEXT("Point"))),Current));B.Input(Toward,TEXT("Tolerance"),FString(TEXT("0.0001")));
   // The body stops curiousReach short of the key on the line from the fish to it, so the head is at the key. The spot does not move as the fish turns.
   V HeadAt=B.Math(TEXT("Subtract_VectorVector"),B.Get(*(P+TEXT("Point"))),B.Math(TEXT("Multiply_VectorFloat"),B.Pin(Toward,TEXT("ReturnValue")),Num(Layer,TEXT("curiousReach"),0)));CuriousGap=B.Unary(TEXT("VSizeXY"),B.Math(TEXT("Subtract_VectorVector"),HeadAt,Current));CuriousHead=HeadAt;CuriousPoint=B.Get(*(P+TEXT("Point")));V A=Add(B,Rand(Seed,72)*2*PI,Mul(B,Time,.18f)),Circle=B.Math(TEXT("Add_VectorVector"),HeadAt,B.Vector(Mul(B,Num(Rule,TEXT("circle"),100),B.Unary(TEXT("Cos"),A)),Mul(B,Num(Rule,TEXT("circle"),100)*.65f,B.Unary(TEXT("Sin"),A)),Depth));Goal=B.Math(TEXT("Add_VectorVector"),Goal,B.Math(TEXT("Multiply_VectorFloat"),B.Math(TEXT("Subtract_VectorVector"),Circle,Goal),B.Get(*(P+TEXT("Blend")))));}
  // Xeneon Control Center: a still-feeding fish (curiousStill) surfaces as it comes: Surface 0 to 1, its share of the way.
  Surface=Mul(B,Curiosity,Num(Layer,TEXT("curiousStill"),0));V Steady=Sub(B,1.f,Surface);
  // Arrive: 0 while it swims over, 1 once its head is at the key. An arrived fish stops swimming forward at once.
  V Arrive=Surfacing?Mul(B,Surface,Sub(B,1.f,B.Clamp(Div(B,Sub(B,CuriousGap,10.f),100.f)))):V(0.f);
  V Escape=B.Math(TEXT("Add_VectorVector"),Current,B.Get(TEXT("FleeGoal")));Goal=B.Math(TEXT("Add_VectorVector"),Goal,B.Math(TEXT("Multiply_VectorFloat"),B.Math(TEXT("Subtract_VectorVector"),Escape,Goal),B.Clamp(Mul(B,Fade,3.f))));
  V AimDelta=B.Math(TEXT("Subtract_VectorVector"),Goal,Current);Goal=B.Math(TEXT("Add_VectorVector"),Current,B.Math(TEXT("Multiply_VectorFloat"),AimDelta,Div(B,350.f,B.Clamp(B.Unary(TEXT("VSizeXY"),AimDelta),1.f,10000.f))));
  Exec=B.Set(TEXT("SwimSeparation"),B.Vector(0.f,0.f,0.f),Exec);
  auto* CacheSchool=B.Node<UK2Node_ExecutionSequence>();CacheSchool->AllocateDefaultPins();B.Connect(Exec,B.Pin(CacheSchool,TEXT("execute")));auto* NeedSchool=B.Branch(B.Unary(TEXT("Not_PreBool"),B.Get(TEXT("SchoolReady"))),CacheSchool->GetThenPinGivenIndex(0));auto* School=B.Call(UGameplayStatics::StaticClass(),TEXT("GetAllActorsWithTag"));B.Input(School,TEXT("Tag"),SchoolTag);B.Connect(B.Pin(NeedSchool,TEXT("then")),B.Pin(School,TEXT("execute")));auto* StoredSchool=B.Set(TEXT("SchoolMembers"),B.Pin(School,TEXT("OutActors")),B.Pin(School,TEXT("then")));B.Set(TEXT("SchoolReady"),FString(TEXT("True")),StoredSchool);
  auto* Count=B.Node<UK2Node_CallArrayFunction>();Count->SetFromFunction(UKismetArrayLibrary::StaticClass()->FindFunctionByName(TEXT("Array_Length")));Count->AllocateDefaultPins();B.Input(Count,TEXT("TargetArray"),B.Get(TEXT("SchoolMembers")));
  auto* Separate=B.Node<UK2Node_ExecutionSequence>();Separate->AllocateDefaultPins();for(int32 J=1;J<16;J++)Separate->AddInputPin();B.Connect(CacheSchool->GetThenPinGivenIndex(1),B.Pin(Separate,TEXT("execute")));
  for(int32 J=0;J<16;J++){auto* Exists=B.Branch(B.Math(TEXT("Less_IntInt"),FString::FromInt(J),B.Pin(Count,TEXT("ReturnValue"))),Separate->GetThenPinGivenIndex(J));auto* Item=B.Node<UK2Node_GetArrayItem>();Item->AllocateDefaultPins();B.Connect(B.Get(TEXT("SchoolMembers")).Pin,Item->GetTargetArrayPin());B.Input(Item,TEXT("Dimension 1"),FString::FromInt(J));auto* Other=B.Call(AActor::StaticClass(),TEXT("K2_GetActorLocation"));B.Input(Other,TEXT("self"),Item->GetResultPin());V Away=B.Math(TEXT("Subtract_VectorVector"),Current,B.Pin(Other,TEXT("ReturnValue"))),D=B.Unary(TEXT("VSizeXY"),Away);V Force=B.Math(TEXT("Multiply_VectorFloat"),Away,Div(B,Mul(B,SchoolForce,B.Clamp(Sub(B,1.f,Div(B,D,SchoolSpace)))),B.Clamp(D,1.f,10000.f)));B.Set(TEXT("SwimSeparation"),B.Math(TEXT("Add_VectorVector"),B.Get(TEXT("SwimSeparation")),Force),B.Pin(Exists,TEXT("then")));}
  Exec=Separate->GetThenPinGivenIndex(16);Goal=B.Math(TEXT("Add_VectorVector"),Goal,B.Math(TEXT("Multiply_VectorFloat"),B.Get(TEXT("SwimSeparation")),Steady));
  auto* Parts=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakVector"));B.Input(Parts,TEXT("InVec"),Current);V CX=B.Pin(Parts,TEXT("X")),CY=B.Pin(Parts,TEXT("Y"));
  V EdgeX=Mul(B,B.Clamp(Div(B,Sub(B,B.Unary(TEXT("Abs"),CX),FMath::Clamp(Num(Layer,TEXT("roamEdge"),1180),300.f,2600.f)),180.f)),Mul(B,CX,-2.f)),EdgeY=Mul(B,B.Clamp(Div(B,Sub(B,B.Unary(TEXT("Abs"),CY),350.f),140.f)),Mul(B,CY,-3.f));// Soft recovery outside the visible display keeps excursions brief.
  Goal=B.Math(TEXT("Add_VectorVector"),Goal,B.Math(TEXT("Multiply_VectorFloat"),B.Vector(EdgeX,EdgeY,0.f),Steady));
  auto* Aim=B.Call(UKismetMathLibrary::StaticClass(),TEXT("FindLookAtRotation"));B.Input(Aim,TEXT("Start"),Current);auto* FlatGoal=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakVector"));B.Input(FlatGoal,TEXT("InVec"),Goal);B.Input(Aim,TEXT("Target"),B.Vector(B.Pin(FlatGoal,TEXT("X")),B.Pin(FlatGoal,TEXT("Y")),B.Pin(Parts,TEXT("Z"))));
  auto* Turn=B.Call(UKismetMathLibrary::StaticClass(),TEXT("RInterpTo_Constant"));B.Input(Turn,TEXT("Current"),B.Pin(B.Call(AActor::StaticClass(),TEXT("K2_GetActorRotation")),TEXT("ReturnValue")));B.Input(Turn,TEXT("Target"),B.Pin(Aim,TEXT("ReturnValue")));B.Input(Turn,TEXT("DeltaTime"),B.Clamp(B.Pin(Tick,TEXT("DeltaSeconds")),0.f,.05f));// RInterpTo_Constant jumps straight to the target when its speed is 0 or less, so the speed never drops below 2 degrees a second.
  B.Input(Turn,TEXT("InterpSpeed"),B.Clamp(Mul(B,Add(B,Add(B,95.f,Mul(B,Fade,200.f)),Mul(B,Mul(B,Curiosity,Num(Layer,TEXT("curiousStill"),0)*420.f),B.Clamp(Div(B,CuriousGap,60.f)))),Sub(B,1.f,Mul(B,Mul(B,Curiosity,Num(Layer,TEXT("curiousStill"),0)),Sub(B,1.f,B.Clamp(Div(B,Sub(B,CuriousGap,20.f),120.f)))))),2.f,100000.f));auto* FlatFacing=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakRotator"));B.Input(FlatFacing,TEXT("InRot"),B.Pin(Turn,TEXT("ReturnValue")));Facing=B.Rotator(B.Pin(FlatFacing,TEXT("Yaw")));
  auto* Pace=B.Call(UKismetMathLibrary::StaticClass(),TEXT("FInterpTo"));B.Input(Pace,TEXT("Current"),B.Get(TEXT("SwimSpeed")));V GulpSlow(1.f);if(Gulper){V GulpAge=Sub(B,Time,B.Get(TEXT("KoiGulpAt")));GulpSlow=Sub(B,1.f,Mul(B,.6f,Mul(B,B.Clamp(Div(B,GulpAge,.5f)),Sub(B,1.f,B.Clamp(Div(B,Sub(B,GulpAge,1.9f),.9f))))));}// Xeneon Control Center: a gulping koi eases off for about 2.5 s.
  B.Input(Pace,TEXT("Target"),Mul(B,GulpSlow,Add(B,Mul(B,Add(B,Add(B,90.f+Rand(Seed,84)*20.f,Mul(B,Fade,330.f)),Mul(B,Curiosity,35.f)),Sub(B,1.f,Mul(B,Curiosity,Num(Layer,TEXT("curiousStill"),0)))),Mul(B,Mul(B,Curiosity,Num(Layer,TEXT("curiousStill"),0)),Mul(B,B.Clamp(Mul(B,CuriousGap,2.2f),0.f,700.f),B.Clamp(Div(B,Sub(B,CuriousGap,15.f),40.f)))))));B.Input(Pace,TEXT("DeltaTime"),B.Pin(Tick,TEXT("DeltaSeconds")));B.Input(Pace,TEXT("InterpSpeed"),Add(B,Add(B,1.5f,Mul(B,Fade,8.f)),Mul(B,Arrive,12.f)));Exec=B.Set(TEXT("SwimSpeed"),B.Pin(Pace,TEXT("ReturnValue")),Exec);
  V Forward=B.Unary(TEXT("GetForwardVector"),Facing,TEXT("InRot"));Position=B.Math(TEXT("Add_VectorVector"),Current,B.Math(TEXT("Multiply_VectorFloat"),Forward,Mul(B,Mul(B,B.Get(TEXT("SwimSpeed")),Sub(B,1.f,Arrive)),B.Clamp(B.Pin(Tick,TEXT("DeltaSeconds")),0.f,.05f))));auto* FlatPosition=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakVector"));B.Input(FlatPosition,TEXT("InVec"),Position);Position=B.Vector(B.Pin(FlatPosition,TEXT("X")),B.Pin(FlatPosition,TEXT("Y")),Depth);
  if(Surfacing){
   // Xeneon Control Center: once a feeding fish is close, it eases onto its spot and faces the key, so it cannot drift or circle.
   V Close=Arrive;
   auto* Look=B.Call(UKismetMathLibrary::StaticClass(),TEXT("FindLookAtRotation"));B.Input(Look,TEXT("Start"),Current);B.Input(Look,TEXT("Target"),CuriousPoint);auto* LookParts=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakRotator"));B.Input(LookParts,TEXT("InRot"),B.Pin(Look,TEXT("ReturnValue")));
   auto* Keep=B.Call(UKismetMathLibrary::StaticClass(),TEXT("RLerp"));B.Input(Keep,TEXT("A"),Facing);B.Input(Keep,TEXT("B"),B.Pin(B.Call(AActor::StaticClass(),TEXT("K2_GetActorRotation")),TEXT("ReturnValue")));B.Input(Keep,TEXT("Alpha"),Close);B.Input(Keep,TEXT("bShortestPath"),FString(TEXT("True")));
   auto* Hold=B.Call(UKismetMathLibrary::StaticClass(),TEXT("RLerp"));B.Input(Hold,TEXT("A"),B.Pin(Keep,TEXT("ReturnValue")));B.Input(Hold,TEXT("B"),B.Rotator(B.Pin(LookParts,TEXT("Yaw"))));B.Input(Hold,TEXT("Alpha"),Mul(B,Close,.08f));B.Input(Hold,TEXT("bShortestPath"),FString(TEXT("True")));Facing=B.Math(TEXT("ComposeRotators"),B.Pin(Hold,TEXT("ReturnValue")),B.Rotator(Mul(B,Mul(B,Close,6.f*1.9f),Mul(B,B.Unary(TEXT("Cos"),Add(B,Mul(B,Time,1.9f),Rand(Seed,77)*6.f)),B.Clamp(B.Pin(Tick,TEXT("DeltaSeconds")),0.f,.05f)))));
   V Anchor=B.Math(TEXT("Subtract_VectorVector"),CuriousPoint,B.Math(TEXT("Multiply_VectorFloat"),B.Unary(TEXT("GetForwardVector"),Facing,TEXT("InRot")),Num(Layer,TEXT("curiousReach"),0)));
   auto* Settle=B.Call(UKismetMathLibrary::StaticClass(),TEXT("VLerp"));B.Input(Settle,TEXT("A"),Position);B.Input(Settle,TEXT("B"),Anchor);B.Input(Settle,TEXT("Alpha"),Mul(B,Close,.25f));auto* SettleParts=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakVector"));B.Input(SettleParts,TEXT("InVec"),B.Pin(Settle,TEXT("ReturnValue")));Position=B.Vector(B.Pin(SettleParts,TEXT("X")),B.Pin(SettleParts,TEXT("Y")),Depth);
  }
 }
 auto* SetTransform=B.Call(AActor::StaticClass(),TEXT("K2_SetActorLocationAndRotation"));B.Input(SetTransform,TEXT("NewLocation"),Position);B.Input(SetTransform,TEXT("NewRotation"),Facing);B.Connect(Exec,B.Pin(SetTransform,TEXT("execute")));Exec=B.Pin(SetTransform,TEXT("then"));
 V Pulse(1.f);for(int32 I=0;I<Rules.Num();I++){auto R=Rules[I]->AsObject();if(Str(R,TEXT("effect"))!=TEXT("pulse"))continue;V P=B.Clamp(Div(B,Sub(B,Time,B.ReadParameter(Collection,FString::Printf(TEXT("R%d_Time"),I),Exec)),Num(R,TEXT("duration"),1.4f)));V Curve=Mul(B,B.Unary(TEXT("Sin"),Mul(B,P,PI)),Sub(B,1.f,P));Pulse=Add(B,Pulse,Mul(B,Curve,Num(R,TEXT("strength"),1)*Num(Layer,TEXT("reactivity"),1)*.1f));}if(Surfacing)Pulse=Mul(B,Pulse,Add(B,1.f,Mul(B,Surface,FMath::Clamp(Num(Layer,TEXT("curiousGrow"),1),.5f,3.f)-1.f)));
 // Xeneon Control Center: a koi drifting deeper (koiRise, as its shader works it out) looks a little smaller, as a deeper school does.
 if(KoiRiseAmt>0){V Sink=Mul(B,KoiRiseAmt,B.Unary(TEXT("Sin"),Add(B,Mul(B,Time,KoiRiseRate),KoiRisePhase)));if(Surfacing)Sink=Mul(B,Sink,Sub(B,1.f,B.Clamp(Surface)));Pulse=Mul(B,Pulse,Sub(B,1.f,Mul(B,.6f,Sink)));}
auto* SetScale=B.Call(AActor::StaticClass(),TEXT("SetActorScale3D"));B.Input(SetScale,TEXT("NewScale3D"),B.Vector(Mul(B,Pulse,Div(B,TrackW,Width)),Mul(B,Pulse,Div(B,TrackH,Height)),1.f));B.Connect(Exec,B.Pin(SetScale,TEXT("execute")));
 if(Surfacing){
  UEdGraphPin* At=B.Parameter(Collection,TEXT("KoiSurface"),Surface,B.Pin(SetScale,TEXT("then")));
  V Wanted=B.Math(TEXT("Add_IntInt"),B.Math(TEXT("Multiply_IntInt"),B.Unary(TEXT("FTrunc"),B.Clamp(Mul(B,Surface,3.f))),FString(TEXT("100"))),FString::FromInt(int32(Depth)));
  auto* Changed=B.Branch(B.Math(TEXT("NotEqual_IntInt"),Wanted,B.Get(TEXT("SortNow"))),At);
  auto* Order=B.Call(UPrimitiveComponent::StaticClass(),TEXT("SetTranslucentSortPriority"));B.Input(Order,TEXT("self"),B.Get(TEXT("SkinObject")));
  B.Input(Order,TEXT("NewTranslucentSortPriority"),Wanted);B.Connect(B.Pin(Changed,TEXT("then")),B.Pin(Order,TEXT("execute")));B.Set(TEXT("SortNow"),Wanted,B.Pin(Order,TEXT("then")));
 }
 if(Flag(Layer,TEXT("nativeComposite"),false)){
  Exec=B.Pin(SetScale,TEXT("then"));auto* P=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakVector"));B.Input(P,TEXT("InVec"),Position);auto* R=B.Call(UKismetMathLibrary::StaticClass(),TEXT("BreakRotator"));B.Input(R,TEXT("InRot"),Facing);
  Exec=B.Parameter(Collection,TEXT("CP_X"),Add(B,B.Pin(P,TEXT("X")),960.f),Exec);Exec=B.Parameter(Collection,TEXT("CP_Y"),Add(B,B.Pin(P,TEXT("Y")),275.f),Exec);
  Exec=B.Parameter(Collection,TEXT("CP_W"),Mul(B,Pulse,TrackW),Exec);Exec=B.Parameter(Collection,TEXT("CP_H"),Mul(B,Pulse,TrackH),Exec);Exec=B.Parameter(Collection,TEXT("CP_R"),B.Pin(R,TEXT("Yaw")),Exec);
  Exec=B.Parameter(Collection,TEXT("CP_V"),B.Unary(TEXT("Conv_BoolToFloat"),B.Get(TEXT("SkinVisible")),TEXT("InBool")),Exec);
 }
 if(!B.Good)return nullptr;FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);FKismetEditorUtilities::CompileBlueprint(BP);if(BP->Status==BS_Error)return nullptr;
 if(auto* CDO=Cast<AActor>(BP->GeneratedClass->GetDefaultObject())){if(Type==TEXT("roam"))CDO->Tags.AddUnique(FName(*SchoolTag));CDO->PrimaryActorTick.bCanEverTick=true;CDO->PrimaryActorTick.bStartWithTickEnabled=true;CDO->SetActorHiddenInGame(!Flag(Layer,TEXT("visible"),true));}
 FAssetRegistryModule::AssetCreated(BP);Package->MarkPackageDirty();return BP;
}

UBlueprint* USkinStudioDeviceBuilder::CreateCompositorBlueprint(const TArray<UMaterialInterface*>& Materials,UMaterialInterface* DisplayMaterial)
{
 using namespace StudioLayerBuilder;
 if(Materials.Num()<1||Materials.Num()>65||!DisplayMaterial)return nullptr;
 for(auto* Material:Materials)if(!Material)return nullptr;
 const FString Name=TEXT("BP_StudioComposite"),Path=TEXT("/Game/Companion/")+Name;
 if(LoadObject<UObject>(nullptr,*(Path+TEXT(".")+Name)))return nullptr;
 UPackage* Package=CreatePackage(*Path);auto* BP=FKismetEditorUtilities::CreateBlueprint(AActor::StaticClass(),Package,FName(*Name),BPTYPE_Normal,UBlueprint::StaticClass(),UBlueprintGeneratedClass::StaticClass());
 if(!BP||BP->UbergraphPages.Num()!=1)return nullptr;
 auto* Root=BP->SimpleConstructionScript->CreateNode(UStaticMeshComponent::StaticClass(),TEXT("CompositeScreen"));auto* Mesh=Cast<UStaticMeshComponent>(Root->ComponentTemplate);
 auto* Plane=LoadObject<UStaticMesh>(nullptr,TEXT("/Game/Companion/Meshes/Plane.Plane"));if(!Plane)return nullptr;
 Mesh->SetStaticMesh(Plane);Mesh->SetMaterial(0,DisplayMaterial);Mesh->SetRelativeScale3D(FVector(19.2,5.5,1));Mesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);Mesh->SetCastShadow(false);Mesh->SetMobility(EComponentMobility::Movable);BP->SimpleConstructionScript->AddNode(Root);
 Graph B(BP);FEdGraphPinType RT;RT.PinCategory=UEdGraphSchema_K2::PC_Object;RT.PinSubCategoryObject=UTextureRenderTarget2D::StaticClass();FEdGraphPinType MID=RT;MID.PinSubCategoryObject=UMaterialInstanceDynamic::StaticClass();FEdGraphPinType Bool;Bool.PinCategory=UEdGraphSchema_K2::PC_Boolean;
 B.Variable(TEXT("FrameA"),RT,TEXT("None"));B.Variable(TEXT("FrameB"),RT,TEXT("None"));B.Variable(TEXT("Ready"),Bool,TEXT("False"));B.Variable(TEXT("DisplayMID"),MID,TEXT("None"));
 for(int32 I=0;I<Materials.Num();I++)B.Variable(*FString::Printf(TEXT("LayerMID%d"),I),MID,TEXT("None"));
 FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);FKismetEditorUtilities::CompileBlueprint(BP);if(BP->Status==BS_Error)return nullptr;
 auto* Begin=B.Event(TEXT("ReceiveBeginPlay"));UEdGraphPin* Exec=B.Pin(Begin,TEXT("then"));
 for(const TCHAR* Target:{TEXT("FrameA"),TEXT("FrameB")}){
  auto* Create=B.Call(UKismetRenderingLibrary::StaticClass(),TEXT("CreateRenderTarget2D"));B.Input(Create,TEXT("Width"),FString(TEXT("1920")));B.Input(Create,TEXT("Height"),FString(TEXT("550")));B.Input(Create,TEXT("Format"),FString(TEXT("RTF_RGBA16f")));B.Connect(Exec,B.Pin(Create,TEXT("execute")));Exec=B.Set(Target,B.Pin(Create,TEXT("ReturnValue")),B.Pin(Create,TEXT("then")));
 }
 for(int32 I=0;I<=Materials.Num();I++){
  const bool Display=I==Materials.Num();const FString Variable=Display?TEXT("DisplayMID"):FString::Printf(TEXT("LayerMID%d"),I);
  auto* Create=B.Call(UKismetMaterialLibrary::StaticClass(),TEXT("CreateDynamicMaterialInstance"));B.Pin(Create,TEXT("Parent"))->DefaultObject=Display?DisplayMaterial:Materials[I];B.Connect(Exec,B.Pin(Create,TEXT("execute")));Exec=B.Set(*Variable,B.Pin(Create,TEXT("ReturnValue")),B.Pin(Create,TEXT("then")));
  auto* Texture=B.Call(UMaterialInstanceDynamic::StaticClass(),TEXT("SetTextureParameterValue"));B.Input(Texture,TEXT("self"),B.Get(*Variable));B.Input(Texture,TEXT("ParameterName"),FString(Display?TEXT("FinalFrame"):TEXT("PreviousFrame")));B.Input(Texture,TEXT("Value"),B.Get(Display?(Materials.Num()%2?TEXT("FrameB"):TEXT("FrameA")):(I%2?TEXT("FrameB"):TEXT("FrameA"))));B.Connect(Exec,B.Pin(Texture,TEXT("execute")));Exec=B.Pin(Texture,TEXT("then"));
 }
 auto* Assign=B.Call(UPrimitiveComponent::StaticClass(),TEXT("SetMaterial"));B.Input(Assign,TEXT("self"),B.Get(TEXT("CompositeScreen")));B.Input(Assign,TEXT("ElementIndex"),FString(TEXT("0")));B.Input(Assign,TEXT("Material"),B.Get(TEXT("DisplayMID")));B.Connect(Exec,B.Pin(Assign,TEXT("execute")));B.Set(TEXT("Ready"),FString(TEXT("True")),B.Pin(Assign,TEXT("then")));
 auto* Tick=B.Event(TEXT("ReceiveTick"));auto* Ready=B.Branch(B.Get(TEXT("Ready")),B.Pin(Tick,TEXT("then")));auto* Clear=B.Call(UKismetRenderingLibrary::StaticClass(),TEXT("ClearRenderTarget2D"));B.Input(Clear,TEXT("TextureRenderTarget"),B.Get(TEXT("FrameA")));B.Connect(B.Pin(Ready,TEXT("then")),B.Pin(Clear,TEXT("execute")));Exec=B.Pin(Clear,TEXT("then"));
 for(int32 I=0;I<Materials.Num();I++){
  auto* Draw=B.Call(UKismetRenderingLibrary::StaticClass(),TEXT("DrawMaterialToRenderTarget"));B.Input(Draw,TEXT("TextureRenderTarget"),B.Get(I%2?TEXT("FrameA"):TEXT("FrameB")));B.Input(Draw,TEXT("Material"),B.Get(*FString::Printf(TEXT("LayerMID%d"),I)));B.Connect(Exec,B.Pin(Draw,TEXT("execute")));Exec=B.Pin(Draw,TEXT("then"));
 }
 if(!B.Good)return nullptr;FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(BP);FKismetEditorUtilities::CompileBlueprint(BP);if(BP->Status==BS_Error)return nullptr;
 if(auto* CDO=Cast<AActor>(BP->GeneratedClass->GetDefaultObject())){CDO->PrimaryActorTick.bCanEverTick=true;CDO->PrimaryActorTick.bStartWithTickEnabled=true;CDO->PrimaryActorTick.TickGroup=TG_PostUpdateWork;}
 FAssetRegistryModule::AssetCreated(BP);Package->MarkPackageDirty();return BP;
}

